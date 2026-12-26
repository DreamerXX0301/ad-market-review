"""One bounded read of local news, grouped by the original China publication day."""
from datetime import datetime, time, timedelta
from unicodedata import normalize

from fastapi import HTTPException

from app.core import connect, digest
from app.services import news_events as archives, news_plan as plan, news_recovery as recovery
from app.services import news_timeline as timeline
from app.services.sync_clock import CHINA


def _text(value):
    return ''.join(normalize('NFKC', value or '').lower().split())


def _hits(item, term, include_links):
    # No joining across fields. A source repeating its title at the
    # beginning of the abstract must not inflate the mention count.
    title = _text(item['title'])
    summary = _text(item.get('summary')).removeprefix(title)
    count = title.count(term) + summary.count(term)
    if count:
        return count, None
    if include_links:
        for key, fields in (('topics', ('name',)), ('symbols', ('name', 'symbol'))):
            for link in item.get(key, []):
                for field in fields:
                    if term in _text(link.get(field)):
                        return 0, link[field]
    return 0, None


def _coverage(day, now, cutoff, confirmed, errors):
    if not archives._retained(day, now.date()):
        return 'expired'
    if day > now.date():
        return 'future'
    lo = int(datetime.combine(day, time(), CHINA).timestamp()) - 1
    hi = min(lo + 86400, int(cutoff.timestamp()))
    if not recovery.clip(confirmed, lo, hi):
        return 'missing'
    if errors or recovery.holes(lo, hi, confirmed):
        return 'partial'
    return 'verified'


def search(query, day=None, *, days=5, include_late=False, include_links=True, on_day=None,
           offset=0, limit=50, revision=None):
    now = archives.now_china()
    selected = now.date() if day is None else archives._day(day)
    if (not 1 <= days <= archives.RETENTION_DAYS or not 1 <= limit <= 100
            or offset < 0 or (offset and not revision) or len(query) > 80 or not _text(query)):
        raise ValueError('请输入 1 至 80 个字符，选择最近 1 至 30 个自然日并核对分页参数')
    term = _text(query)
    end = datetime.combine(selected + timedelta(days=1), time(), CHINA)
    start = end - timedelta(days=days)
    cutoff = min(datetime.combine(selected, time.max, CHINA), now)
    view_at = now if include_late else cutoff
    if on_day is not None and not start.date() <= archives._day(on_day) <= selected:
        raise ValueError('筛选日须在当前检索区间内')
    by_day = {}
    matched = []
    with connect() as db:
        db.execute('BEGIN')
        content = timeline._revision(db, now.date().isoformat())
        token = digest(['news-search-v1', content, selected.isoformat(), days, term, include_late,
                        include_links, on_day])
        if revision is not None and revision != token:
            raise HTTPException(409, '快讯或搜索条件已更新，请从第一页重新读取')
        rows, proofs, errors = timeline.screen_records(db, start, end, now)
        # Resolve corrected titles, moved publications and overlapping briefs
        # before applying the keyword or counting a single result.
        items, _ = timeline._select(rows, cutoff, view_at, start=start, end=end)
        confirmed = recovery.merge((lo, hi) for saved, lo, hi in proofs if saved <= view_at)
        for i in range(days):
            date = selected - timedelta(days=i)
            key = date.isoformat()
            by_day[key] = {'date': key, 'archived': 0, 'matches': 0, 'occurrences': 0, 'linked_only': 0,
                           'coverage': _coverage(date, now, cutoff, confirmed, errors)}
        for row in items:
            item = row['item']
            key = item['published_at'][:10]
            bucket = by_day[key]
            if bucket['coverage'] in ('future', 'expired'):
                continue
            bucket['archived'] += 1
            if bucket['coverage'] == 'missing':
                bucket['coverage'] = 'partial'
            count, linked = _hits(item, term, include_links)
            if not count and not linked:
                continue
            bucket['matches'] += 1
            bucket['occurrences'] += count
            bucket['linked_only'] += int(linked is not None)
            if on_day is None or key == on_day:
                matched.append({**row, 'occurrences': count, 'link_match': linked})
        page = matched[offset:offset + limit]
        sessions = {}
        for row in page:
            published = archives._time(row['item']['published_at'])
            if published.date() not in sessions:
                sessions[published.date()] = plan.session(db, published.date())[0]
            row['phase'] = plan.phase(published, sessions[published.date()])
    summary = {key: sum(bucket[key] for bucket in by_day.values())
               for key in ('archived', 'matches', 'occurrences', 'linked_only')}
    return {'query': query, 'date': selected.isoformat(), 'start': start.date().isoformat(),
            'as_of': view_at.isoformat(), 'include_late': include_late, 'include_links': include_links,
            'on_day': on_day, 'revision': token, 'content_revision': content,
            'reason': '部分留存原件未通过校验，仅统计可核验记录' if errors else None,
            'summary': summary, 'days': list(by_day.values()), 'items': page, 'total': len(matched),
            'offset': offset, 'next_offset': offset + limit if offset + limit < len(matched) else None}
