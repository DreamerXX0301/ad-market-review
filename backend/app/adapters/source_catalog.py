"""Server-owned market adapter and billing classifications, independent of account labels."""

import datetime as dt

CAPABILITIES = {
    'daily': '个股日K', 'index': '指数日K', 'adjustment': '复权与除权', 'topics': '题材与行业',
    'realtime': '行情快照', 'minutes': '分钟K', 'level2': '五档盘口', 'financial': '财务', 'bulk': '全市场批量',
}


def _bulk_source_probes():
    end = int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)
    window = {'interval': '1d', 'start': end - 14 * 86400000, 'end': end}
    return (
        ('daily', '/api/a-share/prices/historical', {'thscode': '600519.SH', **window, 'adjust': 'none'}),
        ('index', '/api/a-share-index/prices/historical', {'thscode': '000001.SH', **window}),
        ('topics', '/api/a-share-index/constituents/ths-stock-list', {'thscode': '881155.TI'}),
        ('realtime', '/api/a-share/prices/snapshot', {'thscodes': '600519.SH'}),
        ('financial', '/api/a-share/financials/income-statements',
         {'thscode': '600519.SH', 'period': 'quarterly', 'limit': 1}),
        ('adjustment', '/api/dump/market-dumps/adjustment-factors/download-url', {}),
        ('bulk', '/api/dump/market-dumps/daily-k-10d/download-url', {}),
    )


# Only these two requests are implemented for this API. An account Key does
# not imply any other endpoints, a paid plan or support for worker collection.
def _kline_probes():
    return (
        ('daily', '/v1/klines', {'symbol': '600519.SH', 'period': '1d', 'count': 2, 'adjust': 'none'}),
        ('index', '/v1/klines', {'symbol': '000001.SH', 'period': '1d', 'count': 2, 'adjust': 'none'}),
    )


CATALOG = {
    'fuyao': {
        'name': '扶摇', 'base_url': 'https://fuyao.aicubes.cn', 'tier': '注册免费',
        'billing_mode': 'registered_free', 'requires_key': True, 'sync_supported': True,
        'configuration_note': '扶摇使用免费注册Key，没有付费套餐需要选择；每项能力仍以当前Key的真实探测结果为准。',
        'description': '免费注册Key；用于全市场盘后同步。日K、指数、题材等能力逐项验证。',
        'supported': {'daily', 'index', 'adjustment', 'topics', 'realtime', 'financial', 'bulk'},
        'probes': _bulk_source_probes,
    },
    'tickflow-public': {
        'name': 'TickFlow 公共历史', 'base_url': 'https://free-api.tickflow.org', 'tier': '免Key免费',
        'billing_mode': 'public_free', 'requires_key': False, 'sync_supported': False,
        'configuration_note': '公共免费服务无需Key，直接验证日K与指数查询；本项目未接入它的全市场批量同步。',
        'description': '无需Key的日周历史查询，适合指数、个股与交叉核验。',
        'supported': {'daily', 'index'}, 'probes': _kline_probes,
    },
    'tickflow': {
        'name': 'TickFlow', 'base_url': 'https://api.tickflow.org', 'tier': '按账号实际权限',
        'billing_mode': 'account', 'requires_key': True, 'sync_supported': False,
        'configuration_note': '计费取决于账号。保存 Key 后需单独授权，才可手动验证个股与指数日 K。',
        'description': '仅支持手动验证个股和指数日 K。小样可能消耗额度或产生费用，未接入付费采集。',
        'supported': {'daily', 'index'}, 'probes': _kline_probes,
    },
}


def free_source(identifier):
    return CATALOG.get(identifier, {}).get('billing_mode') in ('registered_free', 'public_free')


def probe_plan(identifier):
    meta = CATALOG[identifier]
    probes = meta.get('probes')
    if not callable(probes):
        return ()
    return tuple(sample for sample in probes() if sample[0] in meta['supported'])


def account_probes(identifier):
    return probe_plan(identifier) if CATALOG.get(identifier, {}).get('billing_mode') == 'account' else ()


def require_collection_source(kind, parameters):
    """A manual probe can never grant a queued job access to its account."""
    if kind not in ('initialise', 'increment', 'topic_init', 'topic_refresh', 'source_check', 'research'):
        return
    if 'source_id' not in parameters:
        return  # Older jobs still go through their original collector and client checks.
    identifier = parameters['source_id']
    if kind == 'source_check':
        operation = parameters.get('operation')
        if ((operation == 'abnormal_review' and identifier == 'abnormal-public')
                or (operation == 'stock_popularity' and identifier == 'popularity-public')
                or (operation in ('stock_tape', 'stock_focus', 'stock_today') and identifier == 'eastmoney-stock-public')
                or (operation == 'stock_session' and identifier in ('eastmoney-stock-public', 'sina-stock-five-v1', 'baostock-public'))
                or (operation == 'stock_study' and identifier == 'sina-stock-five-v1')
                or (operation == 'stock_notices' and identifier == 'cninfo')
                or (operation == 'stock_cache_clear' and identifier == 'local-files')
                or (operation == 'stock_turnover' and identifier == 'baostock-public')
                or (operation == 'stock_close_turnover' and identifier == 'tencent-stock-close')
                or (operation == 'stock_day_turnover' and identifier == 'eastmoney-valuation-close')
                or (operation == 'stock_market_turnover' and identifier == 'akshare-sina-history')
                or (operation == 'local_coverage_check' and identifier == 'local-files')
                or (operation == 'market_supplement' and identifier in ('local-cache', 'akshare-public'))):
            return
    if not (isinstance(identifier, str) and free_source(identifier) and CATALOG[identifier]['sync_supported']):
        raise ValueError('该任务的行情来源未接入此采集，账号验证授权不能用于任务执行')
