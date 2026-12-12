"""Serve paginated member details using evidence pinned to the selected slot."""
from hashlib import sha256
import json
import re

from fastapi import HTTPException

from app.core import connect, data_dir, get_market, published_dir
from app.services import intraday_service as intraday
from app.services import noon_membership_context as membership
from app.services.intraday_stock_detail import history_for_symbols, closing_for_symbols
from app.services.market_suspensions import suspensions_for_date
from app.services.noon_analysis import number
from app.services.search_matching import identity_match, normalized
from app.services.strategy_limits import quote_index
from app.services.stock_limit_reference import attach_intraday_references
from app.services.supplement_access import supplement_reader

ANCHOR_TABLES = {'auction': 'market_auction_snapshot', 'noon': 'market_noon_snapshot'}
MEMBER_BOARDS = {'all', 'unknown', *membership.BOARDS}
MEMBER_POOLS = {'sealed': 'limit_up', 'broken': 'limit_break'}
HISTORY_SORTS = {'change_30d_pct', 'return_ytd_pct', 'last_limit_up_date', 'limit_up_1y'}
MEMBER_SORTS = {'rank', 'name', 'change_pct', 'amount', 'closing_change_pct', *HISTORY_SORTS}
AUCTION_BASIS = '与题材名单匹配的本次竞价冻结候选'
CLOSE_BASIS = '正式收盘代际的已留存成分与当日收盘行情'
LIVE_BASIS = '采集时冻结代际的已留存成分与该时点报价'


def _result(base, *, state='unknown', reason=None, **fields):
    return {**base, 'state': state, 'items': [], 'total': None, 'matched': 0,
            'pages': 1, 'quote_coverage': None, 'members_complete': False,
            'membership_as_of': None, 'membership_source': None, 'membership_basis': None,
            'unavailable_reason': reason, **fields}


def _pool_scope(base, pools):
    """Keep a confirmed match count separate from completeness of the event source."""
    event = MEMBER_POOLS.get(base.get('pool'))
    if not event:
        return base, None
    codes, complete = pools[event]
    state = 'observed' if complete else 'partial' if codes else 'unknown'
    return {**base, 'pool_state': state}, codes


def _matches(row, needle):
    if not needle:
        return True
    symbol = row['instrument_id']
    match = identity_match(needle, row['name'], symbol, symbol.partition('.')[0])
    return match is not None and not match[1]['is_suggestion']


def _page(base, rows, *, complete, observed, basis, limited=False, pool_codes=None):
    # The denominator always describes the frozen list. Event hits describe
    # confirmed names only, even when the source pool is incomplete.
    count = len(rows)
    valid = sum(row['quote_available'] for row in rows)
    needle = normalized(base.get('query', ''))
    filtered = [row for row in rows
                if (base['board'] == 'all' or base['board'] == row['board'])
                and (pool_codes is None or (row['quote_available'] and row['instrument_id'] in pool_codes))
                and _matches(row, needle)]
    filtered.sort(key=lambda row: (row['change_pct'] is None, -(row['change_pct'] or 0), row['instrument_id']))
    filtered = [{**row, 'rank': rank} for rank, row in enumerate(filtered, 1)]
    field = base['sort']
    history = history_for_symbols(base['date'], base['slot'], [row['instrument_id'] for row in filtered]) if filtered and field in HISTORY_SORTS else None
    market = get_market() if filtered and field == 'closing_change_pct' else None
    closing = closing_for_symbols(base['date'], [row['instrument_id'] for row in filtered], market=market) if market is not None else None
    if field != 'change_pct' or base['direction'] != 'desc':
        known, unknown = [], []
        for row in filtered:
            values = (history or closing)['items'].get(row['instrument_id'], {}) if history or closing else row
            value = values.get(field)
            if field == 'limit_up_1y' and value is None:
                value = values.get('limit_up_1y_observed') or None
            if value is None or value == '':
                unknown.append(row)
            else:
                known.append((value, row))
        known.sort(key=lambda item: item[0], reverse=base['direction'] == 'desc')
        filtered = [row for _, row in known] + unknown
    size = base['limit']
    pages = max(1, (len(filtered) + size - 1) // size)
    page = min(base['page'], pages)
    items = filtered[(page - 1) * size:page * size]
    # Closing sort evaluates the entire original member set before slicing.
    # Annual/history metrics are still fetched only for this visible page.
    if closing is not None:
        history = history_for_symbols(base['date'], base['slot'], [row['instrument_id'] for row in items],
                                      market=market, closing=closing)
        if history.get('reason') == '行情发布代际变化，请刷新':
            return _result(base, reason=history['reason'])
    suspension = suspensions_for_date(base['date'])
    for row in items:
        if not row['quote_available'] and (evidence := suspension.get(row['instrument_id'])):
            row['trading_status'] = 'suspended'
            row['suspension'] = evidence
            row['missing_reason'] = '本日已核验停牌，没有当日成交行情'
    history_page = None if history is None else {
        **history, 'items': {row['instrument_id']: history['items'][row['instrument_id']]
                             for row in items if row['instrument_id'] in history['items']}}
    return _result(base, state='available' if complete and count == valid and not limited else 'partial',
                   items=items, total=count, matched=len(filtered), history=history_page,
                   page=page, pages=pages, quote_coverage={'valid': valid, 'total': count},
                   members_complete=complete and not limited, membership_as_of=observed,
                   membership_source='fuyao', membership_basis=basis)


def _height(value):
    return value if type(value) is int and value > 0 else None


def _stock(symbol, quote=None, *, name=None, change_field='change_pct', price_field='latest_price',
           amount_field='amount', valid=None, state=None, height=None):
    quote = quote or {}
    price = number(quote.get(price_field), positive=True)
    valid = price is not None if valid is None else valid
    board = membership._display_board({'instrument_id': symbol, 'board': quote.get('board')})
    return {'instrument_id': symbol, 'name': name or quote.get('name') or symbol,
            'board': board, 'change_pct': number(quote.get(change_field)) if valid else None,
            'latest_price': price if valid else None, 'amount': number(quote.get(amount_field), nonnegative=True) if valid else None,
            'quote_available': valid, 'limit_up_state': state if valid else None,
            'continue_day_cnt': _height(height) if valid else None,
            'missing_reason': None if valid else '该成员没有可核验的同一时点报价'}


def _snapshot(base):
    slot = base['slot']
    table = ANCHOR_TABLES.get(slot, 'market_intraday_capture')
    column = ' AND slot=?' if slot not in ANCHOR_TABLES else ''
    args = (base['date'], slot) if column else (base['date'],)
    with connect() as connection:
        return connection.execute(
            f'SELECT * FROM {table} WHERE trade_date=?{column} AND snapshot_id IS NOT NULL', args).fetchone()


def _classified_page(page, classifications):
    """Project only verified relationships on this page, never a current directory."""
    for item in page["items"]:
        source = classifications.get(item["instrument_id"]) or {}
        tags = []
        for key, kind, limit in (("industries", "industry", 1), ("topics", "concept", 2)):
            seen = set()
            for tag in source.get(key) or ():
                if not isinstance(tag, dict) or tag.get("kind") != kind or tag.get("source") != "fuyao":
                    continue
                date, name = tag.get("members_observed_date"), tag.get("name")
                if (not membership._day(date) or date > page["date"] or not isinstance(name, str)
                        or not name.strip() or name.strip() in seen):
                    continue
                seen.add(name.strip())
                tags.append({"name": name.strip(), "kind": kind, "member_date": date, "source": "fuyao"})
                if len(seen) == limit:
                    break
        item["themes"] = tags
    return page


def _market_tags(items, reference, end):
    """Use the same compact rules as the saved ladder, after paging and SHA checks."""
    if not items:
        return
    catalog, _, _, _ = intraday._catalog(reference)
    codes = intraday._planned_board_codes(catalog)
    members = intraday._memberships(reference, {code: catalog[code] for code in codes}, end)
    sectors = [{"instrument_id": code, **catalog[code]} for code in members]
    intraday.attach_feedback_themes(items, sectors, members)
    for item in items:
        for tag in item["themes"]:
            tag["source"] = "fuyao"


def _auction(base, row):
    from app.services.auction_integrity import validate_snapshot
    from app.services.auction_topic_summary import build_topic_summary

    try:
        payload = validate_snapshot(dict(row))
    except ValueError:
        return _result(base, reason='竞价快照或来源原件未通过核验')
    summary = build_topic_summary(payload)
    groups = [item for item in summary['groups'] if item['topic_code'] == base['topic_code']]
    if len(groups) != 1:
        return _result(base, reason=summary['reason'] if not summary['groups'] else '本次竞价候选未能核验该题材成员',
                       membership_basis=AUCTION_BASIS)
    group = groups[0]
    quotes = {item['instrument_id']: item for item in payload['quotes']['items']}
    rows = [_stock(symbol, quotes.get(symbol), change_field='auction_pct', price_field='auction_price',
                   amount_field='auction_amount',
                   valid=quotes[symbol].get('state') == 'observed' and number(quotes[symbol].get('auction_pct')) is not None)
            for symbol in group['instrument_ids']]
    page = _page(base, rows, complete=group.get('members_complete') is True,
                 observed=group['members_observed_date'], basis=AUCTION_BASIS, limited=True)
    return _classified_page(page, summary.get('stock_classifications', {}))


def _noon(base, row):
    from app.services.noon_sector_views import close_classifications, sector_member_rows

    raw = row['payload_json'].encode()
    if len(raw) > 8 * 1024 * 1024 or sha256(raw).hexdigest() != row['content_sha256']:
        return _result(base, reason='午评内容未通过SHA核验')
    payload = json.loads(raw)
    if payload.get('date') != base['date'] or payload.get('version') != 'noon-snapshot-v1':
        return _result(base, reason='午评来源身份或日期不符')
    try:
        sector = sector_member_rows(payload, base['topic_code'])
    except HTTPException as error:
        if error.status_code == 404:
            return _result(base, reason=error.detail)
        raise
    if sector['state'] == 'unknown':
        return _result(base, reason=sector['unavailable_reason'], membership_basis=sector['membership_basis'])
    heights = {item['instrument_id']: item.get('continue_day_cnt')
               for item in payload['events'].get('limit_up', {}).get('items', ())}
    items = []
    for item in sector['items']:
        events = set(item['current_events'])
        state = {'limit_up': 'sealed', 'limit_break': 'broken'}.get(next(iter(events))) if len(events) == 1 else None
        items.append(_stock(item['instrument_id'], item, valid=item['quote_available'], state=state,
                            height=heights.get(item['instrument_id']) if state == 'sealed' else None))
    codes = None
    if base.get('pool') in MEMBER_POOLS:
        from app.services.intraday_board_changes import _pools

        base, verified = _pool_scope(base, _pools({**payload, 'slot': 'noon'}))
        codes = {item['instrument_id'] for item in items if item['limit_up_state'] == base['pool']
                 and item['instrument_id'] in verified}
    page = _page(base, items, complete=sector['members_complete'], pool_codes=codes,
                 observed=sector['membership_as_of'], basis=sector['membership_basis'])
    symbols = [item['instrument_id'] for item in page['items']]
    if 'stock_classifications' in payload:
        classifications = membership.frozen_stock_classifications(payload, symbols)
        stored = payload.get('stock_classifications')
        missing = [symbol for symbol in symbols if isinstance(stored, dict) and symbol not in stored]
        # A frozen classification may cover just the overview. For additional
        # symbols, only the same noon file's checked member lists are eligible.
        classifications.update(close_classifications(payload, missing))
    elif 'sector_memberships' in payload:
        classifications = close_classifications(payload, symbols)
    else:
        classifications = membership.build_member_limit_context(payload)['stock_classifications']
    return _classified_page(page, classifications)


def _topic_members(generation, expected_end, code, *, observed=None, reference_sha=None):
    from app.services.auction_topic_summary import _load_original_topics

    if reference_sha is not None:
        from app.analytics.market_storage import safe_object, verify_immutable_file

        path = safe_object(published_dir(), generation + '/reference.json')
        size = path.stat().st_size
        if not 0 < size <= membership.MAX_REFERENCE_BYTES:
            raise ValueError('原代际参考文件超出读取边界')
        verify_immutable_file(path, reference_sha, size)
    # The legacy evidence records the previous session as an upper bound,
    # while the explicit member_reference records the generation's own end.
    topics, _ = _load_original_topics(generation, expected_end,
                                      expected_end if reference_sha is None else None)
    matches = [topic for topic in topics if isinstance(topic, dict) and topic.get('topic_code') == code
               and topic.get('kind') in ('industry', 'concept') and topic.get('source') == 'fuyao'
               and membership._day(topic.get('observed_date')) and topic['observed_date'] <= expected_end
               and (observed is None or topic['observed_date'] == observed)]
    if len(matches) != 1:
        raise ValueError('冻结代际未找到唯一的同来源板块名单')
    topic = matches[0]
    symbols = topic.get('instrument_ids')
    if (not isinstance(symbols, list) or len(symbols) > membership.MAX_MEMBERS
            or any(not isinstance(symbol, str) or not intraday.STOCK_CODE.fullmatch(symbol) for symbol in symbols)
            or len(symbols) != len(set(symbols))):
        raise ValueError('来源成员代码重复、不可识别或超过读取边界')
    return symbols, topic['observed_date'], topic.get('members_complete') is True


def _bound_market(generation):
    current = get_market()
    if current.status().get('snapshot_id') == generation:
        return current
    from app.analytics.market import MarketData

    return MarketData(data_dir(), snapshot_id=generation)


def _closing_quotes(market, symbols, day, previous, *, strict=False):
    """Read two trading days for just the requested symbols."""
    history = market.history_for_instruments(symbols, start=previous or day, end=day)
    actions_known = True
    if strict and hasattr(market, 'data_dir'):
        # The generic market action reader is deliberately lightweight. This
        # new comparison column additionally checks its immutable descriptor.
        from app.analytics.market_storage import safe_object, verify_immutable_file
        try:
            status = market.status()
            generation = status['snapshot_id']
            entries = [row for row in status.get('files', ()) if row.get('role') == 'corporate-actions.parquet']
            if (len(entries) != 1 or entries[0].get('path') != f'published/{generation}/corporate-actions.parquet'
                    or type(entries[0].get('bytes')) is not int or not 0 < entries[0]['bytes'] <= 8 * 1024 * 1024):
                raise ValueError('公司行动来源清单不完整')
            path = safe_object(market.data_dir / 'published', generation + '/corporate-actions.parquet')
            verify_immutable_file(path, entries[0]['sha256'], entries[0]['bytes'])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            actions_known = False
    actions = market.actions_for_instruments(symbols) if actions_known else None

    def valid(row, symbol, at):
        return (_raw_close(row) and (not strict or (
            row.get('date') == at and number(row.get('volume'), positive=True) is not None
            and any(row.get(key) == symbol for key in ('instrument_id', 'thscode'))
            and all(row.get(key) == symbol for key in ('instrument_id', 'thscode') if key in row))))
    quotes = {}
    for symbol in symbols:
        rows = history.get(symbol, ())
        indexed = quote_index(rows)
        current = indexed.get(day)
        if not valid(current, symbol, day):
            continue
        prior = indexed.get(previous)
        change = None
        action_rows = actions.get(symbol) if actions is not None else None
        if strict and action_rows is not None:
            from app.services.noon_prior_events import _day

            if (not isinstance(action_rows, list)
                    or any(not isinstance(action, dict) or not _day(action.get('date'))
                           or any(action.get(key) != symbol for key in ('instrument_id', 'thscode') if key in action)
                           for action in action_rows)):
                action_rows = None
        if (valid(prior, symbol, previous) and action_rows is not None
                and not any(action.get('date') in (None, day) for action in action_rows)):
            change = number((current['close'] / prior['close'] - 1) * 100)
        quotes[symbol] = {**current, 'change_pct': change}
    return quotes


def _raw_close(row):
    return (row and row.get('source') == 'fuyao' and row.get('price_basis') == 'none'
            and number(row.get('close'), positive=True) is not None)


def _close(base):
    from app.services.intraday_brief import read_brief_view
    from app.services.market_supplement import load_supplement
    from app.services.noon_context import _event_cohorts

    day, generation, code = base['date'], base['snapshot_id'], base['topic_code']
    anchors = read_brief_view(day, include_sections=False)['anchors']
    anchor = next((item for item in anchors if item['slot'] == 'close'), None)
    if anchor is None:
        return _result(base, state='missing', reason='所选交易日没有留存正式收盘复盘')
    if anchor['id'] != generation:
        return _result(base, reason='收盘复盘快照已变化，请刷新观察页')
    rotation = anchor.get('rotation_sectors', anchor.get('sectors', ()))
    if not any(item['instrument_id'] == code for item in rotation):
        return _result(base, reason='本份收盘复盘未留存该板块')
    try:
        symbols, observed, complete = _topic_members(generation, day, code)
        market = _bound_market(generation)
        status = market.status()
        calendar = market.calendar()
        if status.get('snapshot_id') != generation or status.get('data_end') != day or day not in calendar:
            return _result(base, reason='本份复盘的原收盘行情代际不可核验')
        position = calendar.index(day)
        names = {row['instrument_id']: row.get('name') for row in market.instruments(limit=10000)}
        quotes = _closing_quotes(market, symbols, day, calendar[position - 1] if position else None)
        reference = {**market.reference(), '_supplement': load_supplement(
            generation, dates=(day,), fields=('public_pools', 'annual_pools', 'annual_down_pools'))}
        events = _event_cohorts(reference, day, quotes)
    except (OSError, ValueError, TypeError, KeyError):
        return _result(base, reason='原收盘代际的同来源成员名单或同日收盘报价未通过核验',
                       membership_basis=CLOSE_BASIS)
    sealed = {item['instrument_id']: item['previous_board_count'] for item in events['limit_up']['items']}
    broken = {item['instrument_id'] for item in events['limit_break']['items']} - sealed.keys()
    rows = [_stock(symbol, quotes.get(symbol), name=names.get(symbol), price_field='close',
                   state='sealed' if symbol in sealed else 'broken' if symbol in broken else None,
                   height=sealed.get(symbol)) for symbol in symbols]
    page = _page(base, rows, complete=complete, observed=observed, basis=CLOSE_BASIS)
    _market_tags(page['items'], reference, day)
    return page


def _member_provenance(snapshot):
    source = snapshot.get('member_reference')
    if source is not None:
        if not isinstance(source, dict):
            return None
        generation, end = source.get('generation'), source.get('date')
        reference_sha = None
    elif snapshot['version'] in intraday.MODERN_VERSIONS:
        # The v5 collector used a fixed market object for both membership
        # discovery and its accepted prior-session source check.
        checks = [row for row in snapshot.get('source_checks', ())
                  if isinstance(row, dict) and row.get('domain') == 'prior_session' and row.get('state') == 'accepted']
        if len(checks) != 1:
            return None
        generation = checks[0].get('generation')
        reference_sha = checks[0].get('reference_sha256')
        end = snapshot.get('relay_feedback', {}).get('prior_session', {}).get('date')
        if not membership.SHA.fullmatch(str(reference_sha)):
            return None
    else:
        return None
    if not membership.GENERATION.fullmatch(str(generation)) or not membership._day(end) or end >= snapshot['date']:
        return None
    return generation, end, reference_sha


def _live(base, row):
    snapshot = intraday.decode_snapshot(row)
    board = snapshot.get('board_stocks', {}).get(base['topic_code']) or {}
    provenance = _member_provenance(snapshot)
    if not provenance:
        return _result(base, reason='此时点未留存可核验的成员名单凭证，只能查看快照中的个股样本',
                       membership_basis=LIVE_BASIS)
    if not board:
        from app.services.intraday_rotation import _quote_projection

        quotes = [item for item in snapshot.get('comparison_input', {}).get('sectors', ())
                  if isinstance(item, dict) and item.get('instrument_id') == base['topic_code']]
        if len(quotes) != 1 or _quote_projection(quotes[0]) is None:
            return _result(base, reason='原快照未留存该板块的唯一可核验指数报价', membership_basis=LIVE_BASIS)
    generation, end, reference_sha = provenance
    try:
        symbols, observed, complete = _topic_members(generation, end, base['topic_code'],
                                                     observed=board.get('member_date'), reference_sha=reference_sha)
        market = _bound_market(generation)
        names = {row['instrument_id']: row.get('name') for row in market.instruments(limit=10000)}
    except (OSError, ValueError, TypeError, KeyError):
        return _result(base, reason='该时点冻结的原成员名单未留存或未通过校验', membership_basis=LIVE_BASIS)
    quotes = membership._quotes(snapshot.get('comparison_input', {}))
    ladder = snapshot.get('ladder', {})
    sealed = {item['instrument_id']: None for item in snapshot.get('sealed_pool_input', {}).get('items', ())}
    for group in ladder.get('groups', ()):
        sealed.update({item['instrument_id']: item.get('board_count') for item in group['items']})
    broken = {item['instrument_id'] for item in ladder.get('broken_board', {}).get('items', ())}
    samples = {item['instrument_id']: item for item in board.get('items', ())}
    for item in samples.values():
        if item.get('limit_up_state') == 'sealed':
            sealed[item['instrument_id']] = item.get('continue_day_cnt')
        elif item.get('limit_up_state') == 'broken':
            broken.add(item['instrument_id'])
    rows = [_stock(symbol, quotes.get(symbol) or samples.get(symbol),
                   name=names.get(symbol),
                   valid=(number(quotes[symbol].get('latest_price'), positive=True) is not None if symbol in quotes
                          else number(samples.get(symbol, {}).get('change_pct')) is not None),
                   state='sealed' if symbol in sealed else 'broken' if symbol in broken else None,
                   height=sealed.get(symbol)) for symbol in symbols]
    from app.services.intraday_board_changes import _pools, _conflicts

    current_pools = _pools(snapshot)
    conflicts = _conflicts(snapshot)
    # Use the conflict-checked pool before slicing, never the truncated board sample.
    base, codes = _pool_scope(base, current_pools)
    result = _page(base, rows, complete=complete, observed=observed, basis=LIVE_BASIS,
                   pool_codes=codes)
    for item in result['items']:
        if not item.get('quote_available'):
            continue
        code = item['instrument_id']
        if code in conflicts:
            item.update(limit_up_state='unknown', limit_down_state='unknown', continue_day_cnt=None)
            continue
        for pool_key, state in (('limit_up', 'sealed'), ('limit_break', 'broken')):
            if code in current_pools[pool_key][0]:
                item['limit_up_state'] = state
                height = current_pools[pool_key][0][code].get('continue_day_cnt')
                if type(height) is int and height > 0:
                    item['continue_day_cnt'] = height
        if code in current_pools['limit_down'][0]:
            item['limit_down_state'] = 'sealed'
    if complete:
        from app.services.intraday_brief import sector_membership_fingerprint

        sector = next((item for item in snapshot.get('comparison_input', {}).get('sectors', ())
                       if item.get('instrument_id') == base['topic_code']), {})
        if sector.get('kind') in ('industry', 'concept'):
            result['member_reference_sha256'] = sector_membership_fingerprint(
                generation, end, base['topic_code'], sector['kind'], observed, symbols)
    try:
        reference = market.reference()
        status = market.status()
        if status.get('data_end') == end and status.get('snapshot_id') == generation:
            _market_tags(result['items'], reference, end)
            attach_intraday_references(snapshot, result['items'], reference.get('master', {}), reference.get('calendar', ()))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return result


@supplement_reader
def read_members(day, slot, snapshot_id, topic_code, *, board='all', page=1, limit=30,
                 sort='change_pct', direction='desc', query='', pool='all'):
    day = intraday.day_value(day)
    live_slots = {item['key'] for item in (*intraday.SLOTS, *intraday.LEGACY_SLOTS)}
    if (slot not in live_slots | {'auction', 'noon', 'close'} or board not in MEMBER_BOARDS
            or not membership.SECTOR.fullmatch(topic_code)
            or not 1 <= page <= 10000 or not 1 <= limit <= 32
            or sort not in MEMBER_SORTS or direction not in ('asc', 'desc')
            or not isinstance(query, str) or len(query) > 80
            or pool not in ('all', *MEMBER_POOLS)
            or (pool != 'all' and slot in ('auction', 'close'))):
        raise HTTPException(422, '盘中板块、时点、排序或分页参数无效')
    if slot == 'close':
        valid_id = membership.GENERATION.fullmatch(snapshot_id)
    else:
        prefix = slot if slot in ANCHOR_TABLES else 'intraday'
        valid_id = re.fullmatch(prefix + r'_[a-f0-9]{32}', snapshot_id)
    if not valid_id:
        raise HTTPException(422, '盘中快照身份无效')
    base = {'date': day, 'slot': slot, 'snapshot_id': snapshot_id, 'topic_code': topic_code,
            'board': board, 'page': page, 'limit': limit, 'sort': sort, 'direction': direction}
    if query or pool != 'all':
        base.update(query=query, pool=pool)
    if slot == 'close':
        return _close(base)
    row = _snapshot(base)
    if row is None:
        return _result(base, state='missing', reason='该时点没有留存行情快照')
    if row['snapshot_id'] != snapshot_id:
        return _result(base, reason='所选时点的快照已变化，请刷新观察页')
    read = {'auction': _auction, 'noon': _noon}.get(slot, _live)
    return read(base, row)
