"""Read-only, whole-pool branch comparisons for an explicitly selected V2 frame."""
from collections import defaultdict
from dataclasses import dataclass, field, replace
import sqlite3

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import intraday_mainline_tracking as tracking
from app.services import review_height, review_theme_map as mapping, review_theme_sources
from app.services.market_mainline_synthesis import classify_source_reasons, placement_key
from app.services.market_node_topics import display_candidates, effective_placements
from app.services.noon_analysis import number

LIMIT = 6
SAMPLES = 3
OTHER = '其余行业'
UNSPECIFIED = (OTHER, '行业待核')
PROOF = review_height.UNVERIFIED


@dataclass
class Snapshot:
    point: dict
    stocks: dict
    quotes: dict
    groups: dict
    scope: dict | None
    missing: int
    feedback_conflicts: dict = field(default_factory=dict)


def _snapshot(conn, row, point, selected, catalog, industries):
    seals, exact = review_height._seals(point, selected)
    if not exact or any(not s['height'] for s in seals.values()):
        raise ValueError('缺完整封板或连板高度')
    facts = review_theme_sources.facts(conn, row, point, selected, seals)
    stocks = {}
    for code, entry in seals.items():
        fact = facts.get(code, {})
        stocks[code] = {'instrument_id': code, 'name': fact.get('name') or entry['name'],
                        'change_pct': entry['change_pct'], 'height': entry['height'],
                        'reason': fact.get('reason')}
    if point['slot'] == 'close':
        bad = set(selected['conflicts'])
        quotes = {k: v for k, v in selected['quotes'].items() if k not in bad and number(v.get('volume'), positive=True)}
    else:
        quotes = {k: v for k, v in selected[0].items() if number(v.get('amount'), positive=True)}
    groups, scope, missing = mapping.classify(catalog, point, stocks, industries)
    feedback = selected.get('feedback_conflicts', {}) if point['slot'] == 'close' else {}
    return Snapshot(point, stocks, quotes, groups, scope, missing, feedback)


def _covered(body):
    return (tracking._covered(body) or
            (body['state'] == 'partial' and body['coverage'].get('market_ok') is True
             and body['coverage'].get('amount_ok') is False))


def _baseline(conn, body, catalog, industries):
    point = body['point']
    idx = sources.SLOTS.index(point['slot'])
    if point['slot'] in ('0935', 'close'):
        row, _ = tracking._previous_close(conn, body, point)
        if row is None:
            return None
        before, at = archive._frame_point(row)
        if at['slot'] != 'close' or at['date'] != body['source']['previous_date']:
            return None
    else:
        if body.get('prior_slot') != sources.SLOTS[idx - 1]:
            return None
        row = conn.execute('''SELECT * FROM intraday_mainline_frame WHERE version=?
            AND trade_date=? AND slot=?''', (archive.VERSION, point['date'], body['prior_slot'])).fetchone()
        if row is None:
            return None
        before, at = archive._frame_point(row)
        started = body['source'].get('collection_started_at') or point['observed_at']
        if (at['date'] != point['date'] or at['slot'] != sources.SLOTS[idx - 1]
                or not _covered(before) or not tracking._known(at, {'available_at': started})):
            return None
    # Never compare different catalogues or temporarily substitute the latest members.
    if (not body.get('membership_catalog') or before.get('membership_catalog') != body['membership_catalog']
            or row['ordinal'] != sources.SLOTS.index(at['slot']) or not tracking._known(at, point)
            or sources.local_time(at['observed_at']) >= sources.local_time(point['observed_at'])):
        return None
    selected = (sources.read_frame_close(conn, row, at, before['source']) if at['slot'] == 'close'
                else sources.read_frame_slot(conn, row, at, source=before['source'], with_names=True))
    return _snapshot(conn, row, at, selected, catalog, industries)


def _branch_rows(now, old, current, earlier):
    keys = set(current) | set(earlier or {})
    # Keep identical buckets in the two frames even if their order changed.
    keys = sorted(keys, key=lambda k: (-len(current.get(k, ())), -len((earlier or {}).get(k, ())), k))
    if len(keys) > 5:
        tail = keys[4:]
        keys = keys[:4] + [OTHER]

        def merge(values):
            return {**values, OTHER: set().union(*(values.get(k, set()) for k in tail))}

        current = merge(current)
        if earlier is not None:
            earlier = merge(earlier)
    rows = []
    for name in keys:
        ids = current.get(name, set())
        prior = earlier.get(name, set()) if earlier is not None else None
        counts = [now.stocks[k]['height'] for k in ids]
        ordered = sorted(ids, key=lambda k: (-now.stocks[k]['height'], k))
        stocks = [{**now.stocks[k], 'prior_height': old.stocks[k]['height']
                   if prior is not None and k in prior else None} for k in ordered]
        rows.append({'key': name, 'name': name, 'sealed': len(ids), 'first': counts.count(1),
                     'second': counts.count(2), 'high': sum(x >= 3 for x in counts),
                     'prior': len(prior) if prior is not None else None,
                     'added': len(ids - prior) if prior is not None else None,
                     'kept': len(ids & prior) if prior is not None else None,
                     'lost': len(prior - ids) if prior is not None else None,
                     'stocks': stocks[:SAMPLES], 'more_stocks': stocks[SAMPLES:]})
    return rows


def _feedback(now, old, before):
    # Losing a reason tag does not mean losing a seal. A missing quote is not a fall.
    dropped = []
    if before:
        for code in before - now.stocks.keys():
            stock = old.stocks[code]
            pct = number(now.quotes.get(code, {}).get('change_pct'))
            if stock['height'] >= 2 and pct is not None:
                dropped.append({'name': stock['name'], 'instrument_id': code, 'height': None,
                                'prior_height': stock['height'], 'change_pct': pct, 'reason': None})
    return sorted(dropped, key=lambda v: (v['change_pct'] > -5, -v['prior_height'],
                                          v['change_pct'], v['instrument_id']))[:SAMPLES]


def _turnover(now, old, rows, key, ids, past, comparable):
    """Freeze the same constituents for both sums. Never treat turnover as net flow."""
    if not comparable or (now.point['slot'] != 'close' and now.point['date'] != old.point['date']):
        return None
    if key == mapping.CONSUMER:
        if not now.scope or now.scope != old.scope:
            return None
        parts = now.scope
        basis = '冻结成员'
    else:
        # Only the two sets of confirmed seals are known, not a full theme roster.
        # Changing attribution would change a denominator without a new price event.
        if len(ids | past) < 3 or any(row['name'] in UNSPECIFIED for row in rows):
            return None
        scope = {row['name']: set() for row in rows}
        for snapshot in (now, old):
            if group := snapshot.groups.get(key):
                for name, codes in group.branches.items():
                    scope[name].update(codes)
        parts = {name: codes for name, codes in scope.items() if codes}
        if len(parts) < 2 or sum(map(len, parts.values())) != len(ids | past):
            return None
        basis = '两档封板样本'
    amounts = {}
    for name, codes in parts.items():
        a = b = 0.
        for code in sorted(codes):
            earlier = number(old.quotes.get(code, {}).get('amount'), positive=True)
            current = number(now.quotes.get(code, {}).get('amount'), positive=True)
            if (not earlier or not current or
                    (old.point['date'] == now.point['date'] and current < earlier)):
                return None
            a += earlier
            b += current
        amounts[name] = a, b
    before = sum(x for x, _ in amounts.values())
    after = sum(x for _, x in amounts.values())
    if not number(before, positive=True) or not number(after, positive=True):
        return None
    for row in rows:
        if row['name'] in amounts:
            a, b = amounts[row['name']]
            row['turnover'] = dict(prior_amount=a, amount=b, prior_pct=100 * (a / before), pct=100 * (b / after))
    return dict(basis=basis, members=sum(map(len, parts.values())), prior_amount=before, amount=after)


def _movement(branches, high, total, prior):
    active = [r for r in branches if r['sealed']]
    if prior is None:
        return '本档观察', 'watch', '、'.join(f"{r['name']} {r['sealed']} 只" for r in active[:3]) or '本档无可核分支'
    if not total:
        return '未见延续', 'down', f'此前 {prior} 只，本档没有符合口径的封板股'
    gains = sorted((r for r in branches if r['sealed'] > r['prior']), key=lambda r: r['prior']-r['sealed'])
    losses = sorted((r for r in branches if r['sealed'] < r['prior']), key=lambda r: r['sealed']-r['prior'])

    def delta(r):
        return f"{r['name']} {r['prior']} → {r['sealed']} 只"

    if gains and losses:
        # Changes in relative rank alone cannot establish rotation.
        former = max(branches, key=lambda r: r['prior'])
        turn = (active[0] in gains and former in losses and active[0]['prior'] < former['prior']
                and active[0]['sealed'] > former['sealed']
                and sum(r['sealed'] == active[0]['sealed'] for r in active) == 1
                and sum(r['prior'] == former['prior'] for r in branches) == 1
                and active[0]['name'] not in UNSPECIFIED and former['name'] not in UNSPECIFIED)
        return '分支轮动' if turn else '分支分化', 'mixed', f'{delta(gains[0])}，{delta(losses[0])}'
    if gains:
        wide = sum(r['name'] not in UNSPECIFIED for r in gains) > 1 and high >= 2 and total >= 3
        return ('多支扩散' if wide else '封板增加', 'up',
                '，'.join(map(delta, gains[:2])))
    if losses:
        return '封板收缩', 'down', '，'.join(map(delta, losses[:2]))
    changed = sum(r['added'] for r in branches)
    if changed:
        return '队伍变化', 'mixed', f'封板仍为 {total} 只，其中 {changed} 只新进入分支名单'
    return '封板持平', 'watch', f'前后均为 {total} 只，封板名单未变'


def _consumer_check(now, ids):
    scope = now.scope
    outer = scope['零售'] | scope['食品饮料']
    travel = scope['餐饮'] | scope['景区与酒店等']
    rest = now.quotes.keys() - (outer | travel)
    eligible = outer & now.quotes.keys()
    count = len(ids & outer)
    summary = f'扣除旅游及酒店，零售和食饮还剩 {count} 只封板'
    valid = (rest and len(eligible) >= len(outer) * .95 and now.stocks.keys() <= now.quotes.keys())
    if not valid:
        return summary + '，可比报价不足。', False
    peers = len(now.stocks.keys() & rest)
    supports = all(ids & scope[k] for k in ('零售', '食品饮料')) and count*len(rest) > peers*len(eligible)
    return (f'{summary}。按可核报价，封板占比 {count}/{len(eligible)}（{count/len(eligible):.2%}），'
            f'其余市场 {peers}/{len(rest)}（{peers/len(rest):.2%}）。'), supports


def _item(key, now, old):
    group = now.groups.get(key)
    earlier = old.groups.get(key) if old else None
    definition = group or earlier
    ids = group.codes if group else set()
    past = earlier.codes if earlier else set()
    high = max((now.stocks[k]['height'] for k in ids), default=0)
    previous_high = max((old.stocks[k]['height'] for k in past), default=0)
    fixed = key in (mapping.CONSUMER, mapping.ROBOT)
    enough = len(ids) >= 3 or (len(ids) >= 2 and high >= 2) or (fixed and high >= 3)
    if not enough and not (len(past) >= 3 and previous_high >= 2):
        return None
    if fixed and group is None:
        return None
    missing = group.missing if group else now.missing
    comparable = bool(old and (earlier or (not fixed and not old.missing)))
    if missing or (earlier and earlier.missing):
        comparable = False
    if not enough and not comparable:
        return None
    before = past if comparable else None
    prior = len(past) if comparable else None
    current_parts = group.branches if group else {}
    old_parts = (earlier.branches if earlier else {}) if comparable else None
    branches = _branch_rows(now, old, current_parts, old_parts)
    dropped = _feedback(now, old, before)
    status, tone, headline = _movement(branches, high, len(ids), prior)
    evidence = []
    if definition.scope:
        evidence.append(definition.scope)
    elif definition.basis == '共同原因':
        evidence.append('按封板股的共同原因归组，分支采用当档扶摇行业。标签可能同时出现，不能据此确认上涨主因。')
    else:
        evidence.append('按当档涨停原因的明确标签分支。同股命中多支时按预设顺序只计一次，未按泛科技名单补入。')
    supports = True
    if key == mapping.CONSUMER:
        check, supports = _consumer_check(now, ids)
        evidence.append(check)
    turnover = _turnover(now, old, branches, key, ids, past, comparable)
    if comparable:
        here = {code: name for name, codes in current_parts.items() for code in codes}
        there = {code: name for name, codes in old_parts.items() for code in codes}
        relabel = {k for k in (ids | past) & now.stocks.keys() & old.stocks.keys() if here.get(k) != there.get(k)}
        if relabel:
            evidence.append(f'{len(relabel)} 只两档均封板但归因有变，分支名单进出不能视为开板或回封。')
            turnover = None
            for branch in branches:
                branch.pop('turnover', None)
            status = '归因变化' if ids - relabel == past - relabel else '归因待辨'
            tone = 'watch'
            headline = f'{len(relabel)} 只持续封板股的归因有变，暂不判断轮动'
        if now.point['date'] != old.point['date']:
            first = {k for k in past if old.stocks[k]['height'] == 1}
            passed = sum(now.stocks[k]['height'] == 2 for k in first & ids)
            if first:
                action = '晋二' if now.point['slot'] == 'close' else '暂封二板'
                evidence.append(f'昨首板 {len(first)} 只，今日同题材可核{action} {passed} 只。')
    if missing or (old and not comparable):
        evidence.append(f'本档有 {missing} 只缺少可核原因。' if missing else '前档原因不完整，暂不比较。')
    many = sum(now.stocks[k]['height'] == high for k in ids)
    if missing:
        caution = '只列已有归因的封板样本，缺失原因不作反证。'
    elif dropped and dropped[0]['change_pct'] <= -5:
        caution = f"{dropped[0]['name']} 前档 {dropped[0]['prior_height']} 板，本档 {dropped[0]['change_pct']:+.2f}%。留意高位分歧。"
    elif not supports:
        caution = '零售与食饮尚未共同印证扩散，行业归属不能证明同一催化。'
    elif len(ids) < 3:
        caution = '同题材封板不足三只，缺少批量响应。'
    elif high < 3:
        caution = '尚无三板及以上封板，继续核对低位接力。'
    elif many > 1:
        caution = f'{many} 只并列 {high} 板，暂不能确认谁在带动。'
    else:
        caution = '高度和封板家数不能单独证明带动关系。'
    if status == '多支扩散' and not supports:
        status, tone = '局部增加', 'watch'
    result = dict(key=key, name=definition.name, basis=definition.basis, status=status, tone=tone,
                  headline=headline, caution=caution, sealed=len(ids), prior=prior, highest=high,
                  branches=branches, evidence=evidence, dropped=dropped, turnover=turnover)
    rank = (not enough, not (len(ids) >= 3 and high >= 3), not (len(ids) >= 3 and high >= 2),
            -len(ids), -high, key)
    return rank, ids or past, result


def project(now, old):
    keys = set(now.groups) | (set(old.groups) if old else set())
    candidates = [candidate for key in keys if (candidate := _item(key, now, old))]
    chosen, seen = [], set()
    for _, ids, row in sorted(candidates, key=lambda item: item[0]):
        # Exact same cohorts should not occupy two slots under different aliases.
        identity = (bool(row['sealed']), frozenset(ids))
        if identity in seen:
            continue
        seen.add(identity)
        chosen.append(row)
        if len(chosen) == LIMIT:
            break
    return chosen


def _display_items(now, items, placements, industries):
    """Recount the affected close lists only. Never derive movement or history from edits."""
    classified = classify_source_reasons({code: stock['reason'] for code, stock in now.stocks.items()})
    reasons = defaultdict(set)
    directions = set()
    for code, (primary, matches) in classified.items():
        for key, name, *_ in matches:
            directions.add((key, name))
            reasons[key].add(code)
        if primary and primary[2] == 'direction':
            directions.add(primary[:2])
            reasons[primary[0]].add(code)
    targets = defaultdict(set)
    labels = {}
    for code, placement in placements.items():
        key = placement_key(placement, directions)
        # A predefined industry chain is not a stock directory. Only its own
        # exact reason title can be attached to that chain in the display.
        for chain, (title, _) in mapping.CHAINS.items():
            if key == 'exact:' + title:
                key = chain
        targets[key].add(code)
        labels[key] = placement
    current = {row['key']: row for row in items}
    adjusted = []
    display = replace(now, stocks={k: {**stock, 'manual_override': placements[k]} if k in placements else stock
                                   for k, stock in now.stocks.items()})
    for key in dict.fromkeys([*sorted(targets), *current]):
        group = now.groups.get(key)
        moved = targets.get(key, set())
        if not moved and (not group or not group.codes.intersection(placements)):
            adjusted.append(current[key])
            continue
        # Start with full, pre-truncation branches. Never add to frozen member
        # sets or count a stock twice when the label confirms its existing tag.
        parts = defaultdict(set)
        if group:
            for branch, codes in group.branches.items():
                parts[branch].update(codes - placements.keys())
        else:
            for code in reasons[key] - placements.keys():
                parts[industries.get(code, '行业待核')].add(code)
        for code in moved:
            branch = next((name for name, codes in group.branches.items() if code in codes), None) if group else None
            if not branch and (not group or group.basis == '共同原因'):
                branch = industries.get(code, '行业待核')
            parts[branch or '手工归类'].add(code)
        parts = {name: codes for name, codes in parts.items() if codes}
        if not parts:
            continue
        ids = set().union(*parts.values())
        branches = _branch_rows(display, None, parts, None)
        name = labels[key]['name'] if moved else group.name
        basis = '展示归类'
        if key.startswith('archive:'):
            basis = '原档标识 ' + key.split(':', 2)[-1]
        elif moved:
            basis = '手工行业' if labels[key]['kind'] == 'industry' else '手工概念'
        adjusted.append(dict(
            key=key, name=name, basis=basis, status='归类后', tone='watch', adjusted=True,
            manual_count=len(moved), sealed=len(ids), highest=max(now.stocks[k]['height'] for k in ids),
            headline=f'归类后 {len(ids)} 只封板，其中手工指定或沿用 {len(moved)} 只。',
            prior=None, branches=branches, dropped=[], turnover=None,
            evidence=['封板和板高取自所选收盘原档。手工标签只改变展示归属，名单与来源原因保留原文。'],
            caution='归类变化不用于判断轮动、晋级或成交占比。切回来源归类可复核原有对比。'))
    return adjusted


def _close_placements(conn, now, old):
    # _baseline already verified the previous trading session, its binding,
    # time of availability and catalogue. Missing proof cannot be bridged.
    day = now.point['date']
    previous = old.point['date'] if old else None
    candidates = display_candidates(conn, day, previous)
    return effective_placements(candidates, day, previous, {k: v['height'] for k, v in now.stocks.items()},
                                {k: v['height'] for k, v in old.stocks.items()} if old else {})


def _dropped_states(items, selected, close):
    # Reuse the price/limit validation of the other review panels, including pool conflicts.
    from app.services import review_stocks

    dropped = [stock for item in items for stock in item['dropped']]
    if not dropped:
        return
    names = {s['instrument_id']: s['name'] for s in dropped}
    try:
        data = (review_stocks._feedback(names, selected) if close
                else review_stocks._slot_feedback(names, *selected))
    except PROOF:
        data = {}
    for stock in dropped:
        quote = data.get(stock['instrument_id'], {})
        state = quote.get('state')
        stock['state'] = state if state in ('normal', 'limit_down') else 'unknown'
        stock['reason'] = quote.get('reason') if stock['state'] == 'unknown' else None


def unavailable(point, reason='本档封板池、板高或原始来源不完整，暂不判断题材变化。'):
    return dict(point=point, previous=None, baseline_note=None, state='unknown', reason=reason, items=[])


def build(conn, frame, body, catalog, selected, *, display_placements=False):
    point = body['point']
    try:
        if not _covered(body) or not catalog:
            return unavailable(point, '所选档位缺少可核行情或冻结名单。')
        industries = mapping._industry_names(catalog, point)
        source = selected()
        now = _snapshot(conn, frame, point, source, catalog, industries)
        try:
            old = _baseline(conn, body, catalog, industries)
        except PROOF:
            old = None
        items = project(now, old)
        _dropped_states(items, source, point['slot'] == 'close')
        extra = {}
        notes = []
        if display_placements and point['slot'] == 'close':
            try:
                placements = _close_placements(conn, now, old)
            except sqlite3.Error:
                notes.append('手工归类未能读取，仅展示来源归类。')
            else:
                if placements:
                    extra['display_items'] = _display_items(now, items, placements, industries)
        if not items and not extra and now.missing:
            return unavailable(point, '当档封板原因不完整，未核到足够的同题材样本。')
        if not old:
            notes.append('相邻档位缺失、封板不全或名单不同，只看本档。')
        if now.missing:
            notes.append(f'本档 {len(now.stocks)} 只封板中 {now.missing} 只缺归因，原因类题材仅列已核样本。')
        if not tracking._covered(body):
            notes.append('缺少可比量能，仅核对封板。')
        return dict(point=point, previous=old.point if old else None, items=items, **extra,
                    state='available' if items or extra else 'empty',
                    reason=None if items else '本档没有达到观察条件的共同题材。',
                    baseline_note=''.join(notes) or None)
    except PROOF:
        return unavailable(point)
