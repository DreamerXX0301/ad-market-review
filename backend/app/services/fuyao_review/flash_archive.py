"""Supplement the existing news reader from the bounded, local flash window."""
from __future__ import annotations

from datetime import datetime

from app.hosted import hosted_site
from app.services import news_events as archives
from app.services.sync_clock import CHINA
from .fields import timestamp, url
from .store import head, load, slot


def revision(db):
    if hosted_site():
        return None
    return head(db, slot('feed')).get('sha')


def _at(value):
    return datetime.fromtimestamp(timestamp(value, True) / 1000, CHINA)


def records(db, start, end, now):
    """Honor publication and collection time independently. Never include live topic tags."""
    sha = revision(db)
    if not sha:
        return [], False
    try:
        flash = load(slot('feed'), sha).get('flash', {})
    except ValueError:
        return [], True
    rows, errors = [], False
    for row in flash.get('items', []):
        try:
            published = _at(row['time'])
            if not start <= published < end or not archives._retained(published.date(), now.date()):
                continue
            captured = _at(row.get('_captured') or flash['fetched_at_ms'])
            if captured > now:
                continue
            link = url(row['url'])
            fields = {'id': row['id'], 'title': row['title'][:350], 'source': '同花顺快讯',
                      'url': link, 'summary': (row.get('summary') or '')[:500] or None,
                      'published_at': published, 'first_seen_at': captured}
            item = archives._news_item(fields, None, now, captured)
            rows.append((item, captured, None, None, None, None))
            detail = row.get('detail')
            if detail and detail.get('content'):
                # An unchanged article can predate the latest retrieval of a legacy list.
                # Do not reveal it before both the list and the body are verifiable.
                obtained = max(captured, _at(detail['fetched_at_ms']))
                if obtained <= now:
                    rows.append(({**item, 'article': detail['content'][:3000]}, obtained,
                                 None, None, None, None))
        except (KeyError, ValueError, TypeError, OverflowError):
            errors = True
    return rows, errors
