"""As-known, bounded SQLite read model for the core observation workbench."""
from datetime import datetime, time, timedelta
from hashlib import sha256
import json
import math
import re

from app.core import digest
from app.services import core_observation as domain
from app.services import core_observation_auction as auction
from app.services.core_observation_engine import _quote as daily_quote, candidate_primary_judgment
from app.services.core_observation_setups import pullback_levels
from app.services.core_observation_sampling import _calendar
from app.services.market_suspensions import _archive_item

VERSION = 'core-observation-overview-v1'
LIMIT = 5


def _stamp(day, hour=0, minute=0):
    local = datetime.fromisoformat(day).date()
    return int(datetime.combine(local, time(hour, minute), domain.CHINA).timestamp() * 1000)


def _end(day):
    return _stamp((datetime.fromisoformat(day).date() + timedelta(days=1)).isoformat())


def _number(value, *, positive=False):
    return value if type(value) in (int, float) and math.isfinite(value) and (not positive or value > 0) else None


def _projection(row, day, *, session=False):
    if row is None:
        return None
    encoded = row['projection_json'].encode()
    receipt = json.loads(row['file_json'])
    value = json.loads(encoded)
    source = value.get('source') or {}
    head = source.get('head') or {}
    basis = row['basis_date'] if session else day
    if (receipt.get('bytes') != len(encoded) or receipt.get('sha256') != sha256(encoded).hexdigest()
            or value.get('version') != domain.VERSION or value.get('date') != day
            or value.get('basis_date') != basis or source.get('kind') != ('session_plan' if session else 'daily_close')
            or head.get('business_date') != basis or value.get('market_snapshot_id') != row['market_snapshot_id']
            or any(head.get(key) != row[key] for key in ('market_snapshot_id', 'primary_snapshot_id'))
            or source.get('pool_sha256') != row['pool_sha256']
            or (not session and (value.get('close_result') or {}).get('state') != 'published_daily')):
        return None
    return value


def _daily(c, day, observed_ms):
    if not day:
        return None, None
    row = c.execute('''SELECT * FROM core_observation_snapshot WHERE trade_date=? AND version=?
        AND published_at_ms>=? AND published_at_ms<? ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
        (day, domain.VERSION, _stamp(day, 15), min(_end(day), observed_ms + 1))).fetchone()
    return row, _projection(row, day)


def _neighbors(receipt, day, receipt_day):
    if not isinstance(receipt, dict):
        return None
    days = receipt.get('days')
    if (receipt.get('date') != receipt_day or receipt.get('state') != 'ready' or receipt.get('source_id') != 'fuyao'
            or not re.fullmatch(r'[0-9a-f]{64}', str(receipt.get('source_sha256')))
            or not isinstance(days, list) or not 1 <= len(days) <= 4096
            or not all(auction._day(value) for value in days) or days != sorted(set(days)) or day not in days):
        return None
    index = days.index(day)
    return days[index - 1] if index else None, days[index + 1] if index + 1 < len(days) else None


def _calendar_context(c, day, current, observed_ms, close):
    # The oldest pre-open session receipt remains available after late republishing.
    row = c.execute('''SELECT * FROM core_observation_session_plan WHERE session_date=? AND version=?
        AND published_at_ms>=? AND published_at_ms<? ORDER BY published_at_ms,snapshot_id LIMIT 1''',
        (day, domain.VERSION, _stamp(day), min(_stamp(day, 9, 30), observed_ms + 1))).fetchone()
    plan = _projection(row, day, session=True)
    source = (plan or {}).get('source') or {}
    receipt = source.get('calendar_receipt') or {}
    neighbors = _neighbors(receipt, day, day)
    if neighbors and (neighbors[0] != plan.get('basis_date') or receipt['source_sha256'] != source.get('calendar_sha256')):
        neighbors = None

    # A close receipt can prove adjacency before a session plan exists. The
    # nearest archived date alone is never accepted as the previous session.
    near = c.execute('SELECT max(trade_date) FROM core_observation_snapshot WHERE trade_date<? AND version=?',
                     (day, domain.VERSION)).fetchone()[0]
    if neighbors is None and near:
        _, previous = _daily(c, near, observed_ms)
        receipt = ((previous or {}).get('source') or {}).get('next_session_calendar_receipt')
        pair = _neighbors(receipt, day, near)
        if pair and pair[0] == near:
            neighbors = pair
    if neighbors is None and day == current:
        neighbors = _neighbors(_calendar(c, day), day, day)
    # A same-day close can extend the next date. It is never an input to
    # the frozen prior-session roster.
    close_receipt = ((close or {}).get('source') or {}).get('next_session_calendar_receipt')
    close_neighbors = _neighbors(close_receipt, day, day)
    previous, upcoming = neighbors or (None, None)
    if close_neighbors and (previous is None or close_neighbors[0] == previous):
        if upcoming and close_neighbors[1] and upcoming != close_neighbors[1]:
            upcoming = None
        else:
            upcoming = upcoming or close_neighbors[1]
    return previous, upcoming


def _known(item, basis, published):
    return (type(item.get('recorded_at_ms')) is int and 0 < item['recorded_at_ms'] <= published
            and all(auction._day(item.get(key)) and item[key] <= basis
                    for key in ('knowledge_date', 'effective_date', 'observed_date')))


def _quote(item, day):
    quote = daily_quote(item.get('quote'), day)
    if quote:
        return {'date': day, 'price': quote['close'], 'change_pct': _number(quote.get('change_pct'))}
    return None


def _roster(value, row, basis):
    chosen = []
    for item in value.get('candidates', []):
        if (item.get('scope') != 'mainboard_core' or item.get('lifecycle') == 'archived'
                or item.get('system_observation_priority') != 'focus' or not _known(item, basis, row['published_at_ms'])
                or item.get('basis_date') != basis or not _quote(item, basis)):
            continue
        order = item.get('attention_order')
        if not order or not isinstance(order[0], int):
            continue
        chosen.append(item)
    return sorted(chosen, key=lambda item: (tuple(item['attention_order']), item['instrument_id']))[:LIMIT]


def _match(items, candidate, *, revision=True):
    return next((item for item in items if all(item.get(key) == candidate.get(key)
                for key in ('candidate_id', 'instrument_id'))
                and (not revision or item.get('revision') == candidate.get('revision'))), None)


def _judgment(projection, item, basis):
    briefing = projection.get('briefing') or {}
    close = (briefing.get('sections') or {}).get('after_close') or {}
    original = next((entry.get('primary_judgment') for entry in
                     [*close.get('items', []), *briefing.get('retained_risks', [])]
                     if entry.get('instrument_id') == item['instrument_id']), None)
    if original and original.get('basis_date') == basis:
        return original
    return candidate_primary_judgment(item, basis, basis)


def _auction_plans(c, day, basis, roster, basis_row, basis_snapshot, stamp):
    if not roster:
        return {}
    params = ','.join('?' for _ in roster)
    rows = c.execute(f'''SELECT * FROM core_observation_auction_plan WHERE target_date=? AND basis_date=?
        AND frozen_at_ms>=? AND frozen_at_ms<?
        AND instrument_id IN ({params}) ORDER BY frozen_at_ms,plan_id''',
        (day, basis, _stamp(basis, 15), min(stamp + 1, _stamp(day, 9, 25)),
         *(item['instrument_id'] for item in roster)))
    members = {item['instrument_id']: item for item in roster}
    sources = {basis_row['snapshot_id']: (basis_row, basis_snapshot)}
    result = {}
    for row in rows:
        symbol = row['instrument_id']
        if symbol in result:
            continue
        try:
            plan = auction._row_plan(row)
        except (TypeError, ValueError):
            continue
        source = plan.get('source') or {}
        source_id = source.get('snapshot_id')
        if not source_id or source.get('market_snapshot_id') != basis_row['market_snapshot_id']:
            continue
        if source_id not in sources:
            generation = (domain.VERSION, basis_row['market_snapshot_id'], basis_row['primary_snapshot_id'])
            stored = c.execute('''SELECT * FROM core_observation_snapshot WHERE snapshot_id=? AND trade_date=?
                AND version=? AND market_snapshot_id=? AND primary_snapshot_id=?
                AND published_at_ms>=? AND published_at_ms<?''',
                (source_id, basis, *generation, _stamp(basis, 15), _end(basis))).fetchone()
            if stored:
                sources[source_id] = (stored, _projection(stored, basis))
            else:
                stored = c.execute('''SELECT * FROM core_observation_session_plan WHERE snapshot_id=? AND session_date=?
                    AND version=? AND market_snapshot_id=? AND primary_snapshot_id=? AND basis_date=?
                    AND published_at_ms>=?''',
                    (source_id, day, *generation, basis, _stamp(day))).fetchone()
                sources[source_id] = (stored, _projection(stored, day, session=True))
        stored, original = sources[source_id]
        item = members[symbol]
        pair = _neighbors(plan.get('calendar'), day, plan.get('calendar', {}).get('date'))
        if (not original or not stored['published_at_ms'] <= plan.get('generated_at_ms', 0) <= row['frozen_at_ms']
                or plan['candidate_id'] != item['candidate_id'] or not _match(original['candidates'], item)
                or plan.get('basis_close') != item['quote']['close']
                or source.get('content_sha256') != json.loads(stored['file_json']).get('sha256')
                or source.get('source_fingerprint') != stored['source_fingerprint']
                or not pair or pair[0] != basis
                or plan['calendar']['date'] not in (basis, day)):
            continue
        result[symbol] = plan
    return result


def _terminal(c, day, stamp, plans):
    if not plans:
        return None, None
    row = c.execute('SELECT * FROM market_auction_snapshot WHERE trade_date=? AND recorded_at_ms<=?',
                    (day, stamp)).fetchone()
    if row:
        try:
            return row, auction._validated_auction(row)
        except (TypeError, ValueError, KeyError):
            pass
    return row, None


def _auction_view(c, day, stamp, current, plan, row, terminal, symbol, enabled):
    result = {'state': 'no_plan', 'label': '缺冻结竞价参考'}
    if not plan:
        if day == current and not enabled:
            result['reason'] = '核心竞价未授权'
        return result
    opening = plan['opening_reference']
    result.update(plan_id=plan['plan_id'], generated_at_ms=plan['generated_at_ms'],
                  generated_date=plan['generated_date'], lower_pct=opening['lower_pct'], upper_pct=opening['upper_pct'],
                  sample_count=opening['sample_count'], reference_state=opening['state'])
    if terminal:
        pair = next((item for item in terminal['universe']['items'] if item['instrument_id'] == symbol), None)
        if pair is None:
            return {**result, 'state': 'no_sample', 'label': '本股无 09:25 样本'}
        if pair.get('plan_id') not in (None, plan['plan_id']):
            return {**result, 'state': 'not_comparable', 'label': '无可比样本', 'reason': '原竞价冻结关联另一份预案'}
        compared = auction.compare_result(plan, terminal, snapshot_id=row['snapshot_id'], source_sha256=row['content_sha256'])
    elif row:
        return {**result, 'state': 'not_comparable', 'label': '无可比样本', 'reason': '原终态未通过完整性核验'}
    else:
        saved = c.execute('''SELECT * FROM core_observation_auction_result
            WHERE plan_id=? AND target_date=? AND instrument_id=? AND recorded_at_ms<=?''',
            (plan['plan_id'], day, symbol, stamp)).fetchone()
        compared = json.loads(saved['payload_json']) if saved else {}
        if (not saved or digest(compared) != saved['content_sha256'] or not saved['source_snapshot_id']
                or saved['source_snapshot_id'] != compared.get('source_snapshot_id')
                or saved['source_sha256'] != compared.get('source_sha256')
                or not re.fullmatch(r'[0-9a-f]{64}', str(saved['source_sha256']))
                or not _stamp(day, 9, 25) <= saved['observed_at_ms'] < _stamp(day, 9, 30)):
            if day == current and not enabled:
                return {**result, 'state': 'disabled', 'label': '核心竞价未授权'}
            if day == current and stamp < _stamp(day, 9, 30):
                return {**result, 'state': 'waiting', 'label': '等待 09:25 终态留存'}
            return {**result, 'state': 'no_sample', 'label': '本股无 09:25 样本'}
    if compared.get('comparison_allowed') is not True:
        return {**result, 'state': 'not_comparable', 'label': '无可比样本',
                'reason': (compared.get('reasons') or [None])[0]}
    actual = compared.get('actual') or {}
    pct = _number(actual.get('auction_pct'))
    price = _number(actual.get('auction_price'), positive=True)
    if pct is None or price is None:
        return {**result, 'state': 'not_comparable', 'label': '无可比样本'}
    label = '高开' if pct > 0 else '低开' if pct < 0 else '平开'
    if opening['state'] == 'historical_reference':
        low, high = opening['lower_pct'], opening['upper_pct']
        label = ('高于低开参考 · 承接待核' if low <= high < 0 < pct else
                 '高于历史参考' if pct > high else '低于历史参考' if pct < low else '在历史参考区间内')
    return {**result, 'state': 'compared', 'label': label, 'price': price, 'change_pct': pct,
            'source_snapshot_id': compared['source_snapshot_id'], 'source_sha256': compared['source_sha256']}


def _intraday_view(day, basis, basis_row, sample_view, item):
    gap = {'state': 'missing', 'label': '本股无匹配 5 分钟采样'}
    if (sample_view.get('date') != day or sample_view.get('basis_date') != basis
            or any(sample_view.get(key) != basis_row[key] for key in ('market_snapshot_id', 'primary_snapshot_id'))):
        return gap
    minute = _match(sample_view['items'], item)
    if not minute:
        return gap
    sample = minute.get('latest_sample')
    if not sample or not re.fullmatch(r'[0-9a-f]{64}', str(sample.get('source_sha256'))):
        return {**gap, 'reason': minute.get('reason')}
    previous_close = _number(sample.get('previous_close'), positive=True)
    projected = {'state': 'watching', 'label': '观察中', 'price': sample['latest_price'],
                 'change_pct': (sample['latest_price'] / previous_close - 1) * 100 if previous_close else None,
                 'slot': sample['slot_key'], 'window_end': minute['window_end'],
                 'sample_id': sample['sample_id'], 'source_sha256': sample['source_sha256'],
                 'session_plan_id': sample_view['session_plan_id'],
                 'reason': minute.get('reason'), 'clock_quality': sample['clock_quality']}
    if minute.get('action_verification') != 'company_action_coverage':
        return {**projected, 'state': 'review', 'label': '有报价 · 结构待核',
                'reason': minute.get('reason') or '原计划仅核到前收一致，公司行动留存不足'}
    confirmation = minute.get('confirmation')
    if minute['state'] == 'unverified':
        return {**projected, 'state': 'review', 'label': '有留样 · 收口证据不足'}
    if minute['state'] == 'invalidated_today':
        defense = minute.get('defense_evidence')
        return {**projected, 'label': '两档跌破防守位 · 盘中失效' if defense else '收口低于防守位 · 失效待复核',
                'state': 'invalidated' if defense else 'review', 'reference': minute['defense_level'],
                'confirmation': {'windows': defense} if defense else None,
                'confirmed_window': defense[-1]['window_end'] if defense else None}
    if confirmation:
        ref = confirmation['reference']
        first = confirmation['windows'][0]['window_end']
        second = confirmation['windows'][1]['window_end']
        if minute['close_5m'] <= ref['price']:
            return {**projected, 'label': '回落至原确认位 · 承接待核', 'state': 'review',
                    'reference': ref, 'confirmed_window': second}
        touch = (confirmation.get('touch_sample') or {}).get('slot_key')
        if confirmation['kind'] == 'pullback' and (not touch or (touch >= '13:00') != (first >= '13:00')):
            return {**projected, 'label': '有站回报价 · 回踩连续性待核', 'state': 'review', 'reference': ref}
        label = {'pullback': '回踩后两档站回', 'prior_high': '两档站上依据日高点',
                 'breakout': '两档站上关键位'}[confirmation['kind']]
        if second != minute['window_end']:
            label = '曾' + label
        return {**projected, 'label': label + ' · 承接待核', 'reference': ref,
                'confirmed_window': second, 'confirmation': confirmation}
    return {**projected, 'reference': minute.get('key_level')}


def build(c, day, current, observed, sample_view):
    stamp = int(observed.timestamp() * 1000)
    close_row, close = _daily(c, day, stamp)
    basis, next_day = _calendar_context(c, day, current, stamp, close)
    basis_row, basis_view = _daily(c, basis, stamp)
    result = {'version': VERSION, 'date': day, 'basis_date': basis, 'next_trade_date': next_day,
              'basis_snapshot_id': basis_row['snapshot_id'] if basis_view else None,
              'basis_published_at_ms': basis_row['published_at_ms'] if basis_view else None, 'items': []}
    if not basis_view:
        reason = ('未留存可核验的相邻交易日日历。' if not basis else
                  f'{basis} 当日未留存可核验的正式收盘名单及发布时间。')
        return {**result, 'state': 'missing_basis', 'reason': reason}
    roster = _roster(basis_view, basis_row, basis)
    if not roster:
        return {**result, 'state': 'empty', 'reason': f'{basis} 正式收盘投影没有符合条件的已核主板重点候选。'}
    plans = _auction_plans(c, day, basis, roster, basis_row, basis_view, stamp)
    raw, terminal = _terminal(c, day, stamp, plans)
    enabled = auction._config(c)['enabled'] if day == current else None
    official_close = close or c.execute('''SELECT 1 FROM dataset_snapshot WHERE module='daily_raw' AND state='published'
        AND data_end=? AND price_basis='none' AND published_at_ms>=? AND published_at_ms<=? LIMIT 1''',
        (day, _stamp(day, 15), stamp)).fetchone()
    for item in roster:
        symbol = item['instrument_id']
        judgment = _judgment(basis_view, item, basis)
        today_item = _match((close or {}).get('candidates', []), item, revision=False)
        today_quote = _quote(today_item, day) if today_item else None
        today_facts = (today_item or {}).get('facts') or {}
        suspension = _archive_item(today_facts.get('suspension')) if today_facts.get('basis_date') == day else None
        suspended = (not today_quote and suspension is not None and suspension['instrument_id'] == symbol
                     and suspension['start_date'] <= day <= suspension['end_date'])
        next_judgment = _judgment(close, today_item, day) if today_quote else None
        stage = ((item.get('analysis') or {}).get('stage') or {})
        stage = stage.get('automatic_assessment') or stage
        reasons = stage.get('reasons') if stage.get('basis_date') == basis and stage.get('state') == 'observed' else None
        summary = item.get('close_summary') or {}
        if summary.get('basis_date') != basis:
            summary = {}
        setup = item.get('overview_setup') or {}
        result['items'].append({
            'instrument_id': symbol, 'candidate_id': item['candidate_id'], 'name': item['name'], 'revision': item['revision'],
            'quote': _quote(item, basis), 'label': judgment['label'],
            'reason': (reasons or [judgment['reason']])[0],
            'basis_candidate': {**item, 'primary_judgment': judgment},
            'setup': setup if setup.get('basis_date') == basis else pullback_levels(item, basis),
            'board_state': summary.get('board_state'), 'board_count': summary.get('board_count'),
            'volume_ratio_median5': summary.get('volume_ratio_median5'),
            'auction': _auction_view(c, day, stamp, current, plans.get(symbol), raw, terminal, symbol, enabled),
            'intraday': _intraday_view(day, basis, basis_row, sample_view, item),
            'next': {'state': ('waiting_close' if not official_close else 'missing_projection' if not close else
                               'suspended' if suspended else 'missing_quote' if not today_quote else
                               'calendar_unknown' if not next_day else 'ready'),
                     'date': next_day, 'basis_date': day, 'close': today_quote,
                     'snapshot_id': close_row['snapshot_id'] if close else None,
                     'judgment': next_judgment, 'conditional': judgment if not next_judgment else None},
        })
    return {**result, 'state': 'ready', 'reason': None}
