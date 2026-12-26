"""Bounded batches for verified, identical missing daily windows only."""
from dataclasses import dataclass

from app.adapters.providers import SECTOR_TAIL_BATCH_PATH
from app.services.sector_history import _CODE, _midnight

MAX_GROUP = 10


def validate_codes(codes, selected):
    if (not isinstance(codes, list) or not 2 <= len(codes) <= MAX_GROUP or selected not in codes
            or not all(isinstance(code, str) and _CODE.fullmatch(code) for code in codes)
            or sorted(set(codes)) != codes):
        raise ValueError('板块批量日线的冻结代码清单不符')


def select_group(data, codes, selected):
    """Validate group identities on every replay. Never infer a code by position."""
    validate_codes(codes, selected)
    if (not isinstance(data, dict) or data.get('interval') != '1d' or 'adjust' not in data
            or data['adjust'] is not None or data.get('thscode') is not None
            or not isinstance(data.get('item'), list) or len(data['item']) > len(codes)):
        raise ValueError('板块日线批量响应结构或指数点位口径不符')
    result = None
    previous = -1
    for group in data['item']:
        if not isinstance(group, dict) or group.get('thscode') not in codes:
            raise ValueError('批量指数响应含有未请求的代码或无效分组')
        index = codes.index(group['thscode'])
        if index <= previous:
            raise ValueError('批量指数响应代码重复或顺序冲突')
        previous = index
        if group['thscode'] == selected:
            result = group
    if result is None:
        raise ValueError('批量响应未返回该板块，保留缺档，未追加单码请求')
    items = result.get('item')
    if (not isinstance(items, list) or 'timestamp' not in result
            or result.get('interval', '1d') != '1d' or result.get('adjust') is not None):
        raise ValueError('批量指数分组时间、报价或口径无效')
    if not items and result['timestamp'] is None:
        raise ValueError('批量响应中该板块为空组，所选交易日未获报价')
    if not items or type(result['timestamp']) is not int or result['timestamp'] < 0:
        raise ValueError('批量指数分组的报价与来源时刻不符')
    return {'thscode': selected, 'interval': '1d', 'adjust': None, 'item': items}


@dataclass
class _Group:
    codes: list
    observed_on: str
    requested: bool = False
    raw: object = None
    failed: bool = False

    def receipt(self, plan):
        from .sector_charts import _source_request
        return _source_request(plan, self.observed_on, batch_codes=self.codes)

    def fetch(self, adapter, receipt):
        from .sector_charts import _source_today, MAX_ARTIFACT_BYTES
        from app.core import dumps
        if self.failed:
            raise ValueError('同批板块日线请求失败，未拆单重发')
        if not self.requested:
            if _source_today() != self.observed_on:
                raise ValueError('板块请求已跨采集日，需重新核对来源滚动边界')
            before = adapter.requests
            try:
                self.raw = adapter.request(SECTOR_TAIL_BATCH_PATH, {
                    'thscodes': ','.join(self.codes), 'interval': '1d',
                    'start': _midnight(receipt['start']), 'end': _midnight(receipt['end']) + 86400000 - 1})
                if len(dumps(self.raw).encode()) + 1 > MAX_ARTIFACT_BYTES:
                    raise ValueError('批量板块日线响应超过本地可复验上限')
            except (ValueError, TypeError, OSError):
                self.failed = True
                raise
            finally:
                self.requested = adapter.requests > before
        return self.raw


def prepare_initial_groups(market, boards, guard):
    """Use only uncached plans. A failed SHA check must not trigger a fresh download."""
    from .sector_charts import _read_cached, _source_today
    calendar = market.calendar()
    for offset in range(0, len(boards), MAX_GROUP):
        prepared = []
        windows = {}
        for board in boards[offset:offset + MAX_GROUP]:
            guard()
            window = error = None
            try:
                if _read_cached(board, calendar) is None:
                    window = (board['start'], board['end'], _source_today())
                    windows.setdefault(window, []).append(board['topic_code'])
            except (ValueError, TypeError, OSError) as exc:
                error = exc
            prepared.append((board, error, window))
        groups = {w: _Group(codes, w[2]) for w, codes in windows.items() if len(codes) > 1}
        for board, error, window in prepared:
            yield board, error, groups.get(window)


def prepare_groups(market, boards, guard):
    """Hold at most ten verified histories. Preserve catalog order and single-board misses."""
    from .sector_charts import prepare_increment, _source_today
    for offset in range(0, len(boards), MAX_GROUP):
        prepared = []
        windows = {}
        for board in boards[offset:offset+MAX_GROUP]:
            guard()
            window = None
            try:
                state = prepare_increment(market, board, guard)
                if state.tail_plan and state.tail_cached is None:
                    # Bind the original missing range as well as the collection date.
                    window = (state.tail_plan['start'], state.tail_plan['end'], _source_today())
                    windows.setdefault(window, []).append(board['topic_code'])
            except (ValueError, TypeError, OSError) as error:
                state = error
            prepared.append((board, state, window))
        groups = {window: _Group(codes, window[2]) for window, codes in windows.items() if len(codes) > 1}
        for board, state, window in prepared:
            yield board, state, groups.get(window)
