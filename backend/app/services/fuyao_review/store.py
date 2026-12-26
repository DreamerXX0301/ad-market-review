"""One bounded, immutable review document per successful publication.

SQLite holds pointers only. The HTTP process may verify/read, never collect.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache

from app.core import atomic_json, digest, dumps, now_ms, published_dir

VERSION = 'fuyao-review-v1'
OPERATION = 'fuyao_review'
MAX_BYTES = 12 * 1024 * 1024
SCOPES = {
    'feed': ('flash', 'topics'),
    'day': ('hot', 'anomaly', 'auction'),
    'stock': ('trend', 'institution', 'anomaly'),
    'current': ('boards', 'notices', 'timeline'),
    'boards': ('boards',),
}
MORE = {
    'flash_more': ('feed', 'flash'), 'topic_more': ('feed', 'topics'),
    'auction_more': ('day', 'auction'), 'notice_more': ('current', 'notices'),
    'stock_auction_more': ('stock', 'auction'),
    'timeline_more': ('current', 'timeline'),
}
DETAIL = {'article': ('feed', 'flash'), 'notice_detail': ('current', 'notices')}
ACTIONS = {**{scope: (scope, None) for scope in SCOPES}, **MORE, **DETAIL,
           'auction': ('day', 'auction'), 'day_anomaly': ('day', 'anomaly'),
           'stock_auction': ('stock', 'auction'), 'stock_anomaly': ('stock', 'anomaly'),
           'institution': ('stock', 'institution'), 'membership': ('current', 'boards'),
           'notices': ('current', 'notices'), 'timeline': ('current', 'timeline')}
LABELS = {
    'flash': 'A 股快讯', 'topics': '热门专题', 'hot': '人气榜', 'anomaly': '异动解读',
    'auction': '历史竞价机会', 'trend': '热度走势', 'institution': '龙虎榜机构',
    'boards': '当前板块', 'notices': '近期公告', 'timeline': '个股新闻',
}


def slot(scope, day=None, symbol=None):
    return ':'.join((VERSION, scope, day or '-', symbol or '-'))


def head(db, key):
    row = db.execute('SELECT value_json FROM platform_setting WHERE key=?', (key,)).fetchone()
    return json.loads(row[0]) if row else {}


def bind(db, key, value):
    db.execute("""INSERT INTO platform_setting(key,value_json,updated_at_ms) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at_ms=excluded.updated_at_ms""",
        (key, dumps(value), now_ms()))


def _path(sha):
    root = published_dir() / VERSION
    if not isinstance(sha, str) or not re.fullmatch('[0-9a-f]{64}', sha) or root.is_symlink():
        raise ValueError('同花顺资料索引核验失败')
    path = root / (sha + '.json')
    if path.is_symlink():
        raise ValueError('同花顺资料文件无法核验')
    return path


def load(key, sha):
    if sha is None:
        return {}
    try:
        path = _path(sha)
        if path.stat().st_size > MAX_BYTES:
            raise ValueError
        doc = json.loads(path.read_text(encoding='utf8'))
        if (not isinstance(doc, dict) or doc.get('slot') != key or doc.get('version') != VERSION
                or not isinstance(doc.get('sections'), dict) or digest(doc) != sha):
            raise ValueError
        return doc['sections']
    except (ValueError, TypeError, OSError, RecursionError):
        raise ValueError('同花顺本机资料未通过完整性核验，请重新采集该组资料') from None


def save(key, sections):
    doc = {'slot': key, 'version': VERSION, 'sections': sections}
    if len(dumps(doc).encode()) + 1 > MAX_BYTES:
        raise ValueError('同花顺本次资料超出本机单份留存上限，请缩小范围')
    sha = digest(doc)
    atomic_json(_path(sha), doc)
    return sha


@lru_cache(maxsize=2)
def _daily_index(key, sha, path, fingerprint):
    """Index only verified immutable day files. Keep the cache local to this reader."""
    sections = load(key, sha)
    by_symbol = {}
    for name in SCOPES['day']:
        section = sections.get(name)
        if not section:
            continue
        by_code = {}
        for row in section['items']:
            symbol = row.get('id' if name == 'hot' else 'symbol')
            if symbol:
                by_code.setdefault(symbol, []).append(row)
        by_symbol[name] = (section, by_code)
    return by_symbol


def daily_sections(day, sha, symbol=None, part=None):
    """Return only the requested stock or section. Never copy a market page per stock."""
    if not sha:
        return {}
    try:
        path = _path(sha)
        stat = path.stat()
        fingerprint = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
        index = _daily_index(slot('day', day), sha, path, fingerprint)
        return {name: {**section, 'items': codes.get(symbol, []) if symbol else section['items']}
                for name, (section, codes) in index.items() if not part or name == part}
    except (KeyError, TypeError, OSError):
        raise ValueError('同花顺交易日资料未通过核验，请重新采集') from None


def project(sections, *, summary=False):
    """Keep provider continuation tokens and detail identifiers off the wire."""
    result = {}
    for name, section in sections.items():
        items = []
        for item in section['items']:
            if summary and name == 'boards':
                items.append({'id': item['id'], 'received': item.get('indexes') is not None})
                continue
            if summary and name == 'flash':
                items.append({'id': item['id'], 'title': item['title'], 'url': item.get('url'),
                              'can_open': bool(item.get('_encoded')), 'has_detail': bool(item.get('detail'))})
                continue
            view = {key: value for key, value in item.items() if not key.startswith('_')}
            if name == 'flash':
                view['can_open'] = bool(item.get('_encoded'))
            items.append(view)
        result[name] = {key: value for key, value in section.items() if not key.startswith('_')}
        result[name].update(items=items, more=bool(section.get('_cursor')), label=LABELS[name])
        if name == 'auction' and section.get('overlap'):
            result[name]['warning'] = f"来源分页重叠，已去重 {section['overlap']} 条，仍可能有缺档。"
    return result
