"""Bounded, as-of branch comparisons. Each day's assessment uses only its own prefix."""
from collections import Counter
import json

from fastapi import HTTPException

from app.services import intraday_mainline as archive, intraday_mainline_sources as sources
from app.services import intraday_service as intraday, review_stocks, review_theme_history_sources
from app.services import review_theme_map as mapping, review_themes as themes
from app.services import review_theme_payoff, review_theme_renewal, review_theme_roles, review_theme_transition
from app.services.review_theme_session import Session, issue as _issue

VERSION = 'theme-history-v1'


def _switch(prev, today):
    a, b = prev.lead(), today.lead()
    if (a and b and a != b and prev.counts[a] >= 2 and today.counts[b] >= 2
            and prev.counts[a] > today.counts[a] and prev.counts[b] < today.counts[b]
            and not _issue(prev, today)):
        return a, b
    return None


def _difference(prev, today, name):
    return f'{name} {prev.counts[name]} → {today.counts[name]} 只'


def _recheck(earlier, prev, today, passed):
    """Keep the verdict on yesterday even if today is already another switch."""
    switch = earlier and _switch(earlier, prev)
    if not switch:
        return None
    branch = switch[1]
    result = dict(branch=branch, date=prev.snapshot.point['date'])
    if not today.close or passed is None:
        return dict(**result, state='pending' if not today.close else 'unknown', promoted=None)
    n = sum(today.branch[k] == branch for k in passed)
    retained = today.lead() == branch and today.counts[branch] >= 2
    state = 'lost' if not retained else 'held' if n else 'no_promotion'
    return dict(**result, state=state, promoted=n)


def _assessment(earlier, prev, today, passed, recheck):
    a, b = prev.lead(), today.lead()
    net = len(today.ids) - len(prev.ids)
    delta = f'封板 {len(prev.ids)} → {len(today.ids)} 只'
    if not today.close:
        if not today.ids:
            return '盘中未封', 'watch', '暂未见同题材封板，等待收盘核对。'
        focus = f'{b}暂居首位' if b else '暂未形成明确的领先分支'
        return '盘中观察', 'watch', f'{focus}。相较昨收暂有 {len(passed)} 只晋级，收盘再核对。'
    if not today.ids:
        return ('未见延续', 'down', f'{delta}。') if prev.ids else ('暂无封板', 'watch', '两日均未见同题材封板。')
    if not prev.ids:
        return '出现封板', 'watch', '前一收盘未见同题材封板，需继续核对次日接力。'
    if recheck and recheck['state'] in ('held', 'no_promotion'):
        n = recheck['promoted']
        supported = today.key != mapping.CONSUMER or themes._consumer_check(today.snapshot, today.ids)[1]
        if not n:
            return '接力待证', 'watch', f'{b}仍居首，分支内没有晋级股。'
        evidence = f'{b}连续两日居首，分支内 {n} 只晋级。'
        if len(today.ids) < 3 or today.peak < 3:
            return '分支延续', 'watch', evidence + '全题材未同时达到三板和三只封板。'
        if not supported:
            return '分支延续', 'watch', evidence + '零售与食饮尚未共同印证大消费扩散。'
        if any(s.name_check() for s in (earlier, prev, today)):
            return '接力待证', 'watch', evidence + '分支排序对样本选择敏感。'
        return '接力有支撑', 'up', evidence + f'{delta}。'
    if _switch(prev, today):
        count = sum(today.branch[k] == b for k in passed)
        relay = f'其中 {count} 只晋级' if count else '新领先分支没有晋级股'
        return '分支换位', 'mixed', (f'{_difference(prev, today, a)}，{_difference(prev, today, b)}。'
                              f'{relay}，看下一收盘能否维持。')
    if recheck:
        return '接力未稳', 'mixed', f'昨日领先的{a}今天未能保持优势。{delta}。'
    if a and b and a != b:
        info = f'{_difference(prev, today, a)}，{_difference(prev, today, b)}。'
        if today.counts[a] > prev.counts[a] and today.counts[b] > prev.counts[b]:
            return '两支同增', 'up', info + '原领先分支也在增加。'
        if today.counts[a] < prev.counts[a] and today.counts[b] < prev.counts[b]:
            return '两支同减', 'down', info + '新首位的封板也在减少。'
        return '排名变化', 'mixed', info + '尚不满足分支换位条件。'
    top_passed = prev.peak >= 2 and bool(set(prev.tops) & passed)
    if net < 0 and top_passed:
        return '高度升，封板减', 'mixed', f'{delta}。昨日最高板仍有晋级，题材封板面缩小。'
    if net < 0:
        return '封板收缩', 'down', f'{delta}。最高板 {prev.peak} → {today.peak} 板。'
    if prev.peak >= 3 and not top_passed:
        if any(today.disputed_close(k) for k in prev.tops):
            return ('前高晋级待核', 'watch', f'昨日最高 {prev.peak} 板晋级待核，收盘报价与涨停池记录冲突。'
                    f'{delta}。已确认同支晋级 {len(passed)} 只。')
        return '高位断档', 'mixed', f'昨日最高 {prev.peak} 板未晋级。{delta}。'
    if net:
        return '封板增加', 'up', f'{delta}。其中首板 {sum(today.height(k) == 1 for k in today.ids)} 只。'
    return '封板持平', 'watch', f'{delta}。同支晋级 {len(passed)} 只。'


def _branches(prev, today, passed):
    # Both counts and turnover use the same branch labels, including branches lost today.
    prior = prev.counts if passed is not None else Counter()
    labels = sorted(today.counts.keys() | prior.keys(), key=lambda k: (-today.counts[k], -prior[k], k))
    promotions = Counter(today.branch[k] for k in passed or ())
    rows = [dict(name=k, sealed=today.counts[k], prior=prior[k] if passed is not None else None,
                 promoted=promotions[k] if passed is not None else None) for k in labels]
    if len(rows) > 5:
        tail = rows[4:]
        rows = rows[:4] + [dict(name=themes.OTHER, **{
            k: sum(r[k] for r in tail) if tail[0][k] is not None else None
            for k in ('prior', 'sealed', 'promoted')})]
    sample = None
    if passed is not None and rows and today.close and len(labels) <= 5:
        # Named chains keep empty buckets too. The consumer denominator includes all members.
        names = {name for s in (prev, today) if s.key in s.snapshot.groups
                 for name in s.snapshot.groups[s.key].branches}
        raw = [dict(name=name) for name in sorted(names)]
        totals = themes._turnover(today.snapshot, prev.snapshot, raw, today.key, today.ids, prev.ids, True)
        if totals:
            sample = dict(basis=totals['basis'], members=totals['members'])
            shares = {r['name']: r['turnover'] for r in raw if r.get('turnover')}
            for row in rows:
                if share := shares.get(row['name']):
                    row.update(prior_pct=share['prior_pct'], pct=share['pct'])
    return rows, sample


def _day(earlier, prev, today):
    row = dict(**today.summary(), promoted=None, first_promoted=None, promotions=[],
               promotion_min=None, without_high=None)
    passed = None
    check = today.name_check()
    if prev is None:
        status, tone = ('归因不全' if today.partial else '窗口起点'), 'watch'
        detail = '只列已核封板样本。' if today.partial else '从这个时点开始对照。'
    elif issue := _issue(prev, today):
        status, detail = issue
        tone = 'watch'
        # A missing label elsewhere does not erase verified progression of named peers.
        matched = [k for k in today.ordered if k in prev.ids and today.branch[k] == prev.branch[k]
                   and today.branch[k] not in themes.UNSPECIFIED and today.height(k) == prev.height(k) + 1]
        if matched:
            row.update(promotion_min=len(matched), promotions=[today.stock(k) for k in matched[:3]])
    else:
        passed = prev.ids & today.ids  # _issue verified branch identity and the exact board increment
        row.update(promoted=len(passed), first_promoted=sum(prev.height(k) == 1 for k in passed),
                   promotions=[today.stock(k) for k in today.ordered if k in passed][:3])
        if prev.peak >= 2:
            # Exclude every tied high, even when the UI only has room to show three names.
            remaining = today.ids.difference(prev.tops)
            row['without_high'] = dict(excluded=len(prev.tops), sealed=len(remaining),
                                       promoted=len(remaining & passed),
                                       highest=max(map(today.height, remaining), default=0))
    recheck = _recheck(earlier, prev, today, passed)
    if passed is not None:
        status, tone, detail = _assessment(earlier, prev, today, passed, recheck)
        if _switch(prev, today):
            check = check or prev.name_check()
        elif recheck:
            check = check or prev.name_check() or earlier.name_check()
    branches, sample = _branches(prev, today, passed)
    exemplar = next((k for k in today.ordered if today.branch[k] == today.lead()
                     and today.stocks[k].get('reason')), None)
    source = dict(**today.stock(exemplar), reason=today.stocks[exemplar]['reason']) if exemplar else None
    return dict(**row, status=status, tone=tone, detail=detail, branches=branches, sample=sample, recheck=recheck,
                sensitivity=check, example=source)


def _anchors(prev, now, selected):
    if not prev or prev.partial or prev.peak < 2:
        return []
    names = {k: prev.stocks[k]['name'] or k for k in prev.tops}
    try:
        quotes = (review_stocks._feedback(names, selected) if now.close
                  else review_stocks._slot_feedback(names, *selected))
    except themes.PROOF:
        quotes = {}
    rows = []
    for k in names:
        quote = quotes.get(k, {})
        state = quote.get('state', 'unknown')
        height = quote.get('board_count')
        if state == 'limit_up' and k not in now.ids:
            note = '归因待核' if now.partial else '归因变化'
        elif state == 'limit_up' and prev.branch[k] != now.branch[k]:
            note = '分支变化'
        elif state == 'limit_up' and height == prev.peak + 1:
            note = '晋级' if now.close else '暂晋级'
        else:
            note = {'limit_up': '板高待核', 'normal': '未封', 'limit_down': '跌停'}.get(state, '待核')
        rows.append({**prev.stock(k), 'note': note, 'quote': quote or
                     dict(state='unknown', change_pct=None, board_count=None)})
    return sorted(rows, key=lambda r: (r['quote']['state'] != 'limit_down',
                                       r['quote']['change_pct'] is None, r['quote']['change_pct'],
                                       r['instrument_id']))


def _history(chain, selected, yesterday):
    key = chain[-1].key
    group = next(s.snapshot.groups[key] for s in reversed(chain) if key in s.snapshot.groups)
    days = [_day(chain[i-2] if i > 1 else None, chain[i-1] if i else None, s)
            for i, s in enumerate(chain)]
    anchors = _anchors(chain[-2] if len(chain) > 1 else None, chain[-1], selected)
    return dict(key=key, name=group.name, yesterday=yesterday, days=days,
                anchor_count=len(anchors), anchors=anchors[:3])


def _followups(snapshots, selected, items):
    """Keep failed nodes in reach for two closes, without giving them a place on today's list."""
    if len(snapshots) < 3:
        return []
    visible = {row['key'] for row in items}
    candidates = {}
    last = []
    for i in range(max(0, len(snapshots)-4), len(snapshots)-1):
        past = themes.project(snapshots[i], snapshots[i-1] if i else None)
        if i > 0 and i >= len(snapshots)-3:
            for key in [*(t['key'] for t in past), *last]:
                if key not in visible:
                    candidates.setdefault(key, set()).add(snapshots[i].point['date'])
        last = [t['key'] for t in past if t['sealed']]
    rows = []
    for key, dates in candidates.items():
        chain = [Session(s, key) for s in snapshots]
        if not (result := review_theme_transition.transition(chain)):
            continue
        events = [e for e in result['events'] if e['date'] in dates and e['kind'] != 'unknown']
        if events:
            row = _history(chain, selected, False)
            row['transition'] = {**result, 'events': events}
            rows.append(row)
    return sorted(rows, key=lambda r: r['transition']['events'][0]['date'], reverse=True)


def _enrich(conn, now, selected, chains, items, extra):
    if not chains:
        return
    try:
        tapes, quotes = review_theme_roles.evidence(conn, chains, selected, now)
    except review_theme_history_sources.UNVERIFIED:
        tapes, quotes = None, {}
    try:
        earlier = review_theme_payoff.earlier_order(conn, chains, now)
    except review_theme_history_sources.UNVERIFIED:
        earlier = None
    for i, (item, chain) in enumerate(zip([*items, *extra], chains, strict=True)):
        comparable = item['days'][-1]['promoted'] is not None
        if i < len(items) and tapes is not None:
            try:
                item['linkage'] = review_theme_roles.build(chain, comparable, tapes, quotes)
            except review_theme_history_sources.UNVERIFIED:
                pass
        try:
            if value := review_theme_payoff.build(chain, comparable, tapes or {}, quotes, earlier):
                item['payoff'] = value
        except review_theme_history_sources.UNVERIFIED:
            pass
        try:
            tape = (tapes or {}).get(chain[-1].snapshot.point['date'])
            if renewal := review_theme_renewal.build(chain, tape):
                item['renewal'] = renewal
        except review_theme_history_sources.UNVERIFIED:
            pass


def project(snapshots, selected, keys, *, conn=None, now=None, followups=None):
    yesterday = []
    if len(snapshots) > 1:
        past = themes.project(snapshots[-2], snapshots[-3] if len(snapshots) > 2 else None)
        yesterday = [r['key'] for r in past if r['sealed']]
    items, chains = [], []
    for key in dict.fromkeys([*keys, *yesterday]):
        if not any(key in s.groups for s in snapshots):
            continue
        chain = [Session(s, key) for s in snapshots]
        chains.append(chain)
        items.append(_history(chain, selected, key in yesterday))
        if transition := review_theme_transition.transition(chain):
            items[-1]['transition'] = transition
    if followups is not None:
        followups.extend(_followups(snapshots, selected, items))
        chains.extend([Session(s, row['key']) for s in snapshots] for row in followups)
    if conn is not None:
        _enrich(conn, now or intraday.now_china(), selected, chains, items, followups or [])
    return items


def read(day, slot, snapshot_id, keys, *, connection=None, now=None):
    day = intraday.day_value(day)
    if slot not in sources.SLOTS or len(keys) > themes.LIMIT or any(not 1 <= len(k) <= 128 for k in keys):
        raise HTTPException(422, '跨日观察档位或题材参数无效')
    base = dict(version=VERSION, date=day, slot=slot, snapshot_id=snapshot_id)
    try:
        with (connection or archive.connect)() as conn:
            conn.execute('PRAGMA query_only=ON')
            conn.execute('BEGIN')
            snapshots, selected, gap = review_theme_history_sources.load(
                conn, day, slot, snapshot_id, now=now, review_feedback=True)
            if snapshots:
                extra = []
                items = project(snapshots, selected, keys, conn=conn, now=now, followups=extra)
        if snapshots:
            result = dict(**base, points=[s.point for s in snapshots], items=items, reason=gap,
                          state='partial' if gap else 'available' if items else 'empty')
            if extra:
                result['followups'] = extra
            if (items or extra) and (pair := review_theme_transition.comparison(snapshots)):
                result['comparison'] = pair
            if _fits(result):
                return result
            events = [e for item in [*extra, *items] for e in item.get('transition', {}).get('events', [])
                      if 'drawdown' in e]
            for event in events:
                event['drawdown'].pop('members', None)
                for check in event['checks']:
                    check['repair'].pop('prices', None)
            if events and _fits(result):
                return result
            for event in events:
                event.pop('drawdown')
                for check in event['checks']:
                    check.pop('repair')
            for optional in ('renewal', 'payoff'):
                if _fits(result):
                    return result
                for item in [*extra, *items]:
                    item.pop(optional, None)
            if extra and not _fits(result):
                result.pop('followups')
            for optional in ('transition', 'linkage'):
                if _fits(result):
                    return result
                result.pop('comparison', None)
                for item in items:
                    item.pop(optional, None)
            if _fits(result):
                return result
            gap = '所选题材历史超出展示容量。'
    except themes.PROOF:
        gap = '跨日来源未通过核验，暂时无法比较。'
    return dict(**base, state='unknown', points=[], items=[], reason=gap)


def _fits(result):
    return len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode()) <= 256 * 1024
