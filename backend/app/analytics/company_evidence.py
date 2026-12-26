"""Display-only rules for dated company disclosures. Never infer a legal outcome."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
import math
import re
import unicodedata
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

CHINA = ZoneInfo('Asia/Shanghai')
ANNUAL_SOURCE = 'eastmoney-annual'
YEARS = 5


@dataclass
class Material:
    """One checked local receipt. Its retrieval time is distinct from the disclosure date."""
    source: str
    fetched_at: str | None
    annual: list[dict] = field(default_factory=list)
    notices: list[dict] = field(default_factory=list)
    start: str | None = None
    end: str | None = None
    complete: bool = False
    reason: str | None = None
    as_of: str | None = None


def calendar_date(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def local_time(value):
    if not isinstance(value, str):
        return None
    try:
        stamp = datetime.fromisoformat(value)
        if stamp.tzinfo is not None:
            return stamp.astimezone(CHINA).isoformat(timespec='milliseconds')
    except (ValueError, OverflowError):
        pass
    return None


def _annual_row(symbol, day, fetched, source, row):
    year, value = row['year'], row.get('profit')
    published, updated = row['published_date'], row.get('updated_date')
    stamp = local_time(row.get('fetched_at', fetched))
    if (type(value) not in (int, float) or abs(value) > 2**53 - 1 or not math.isfinite(value)
            or not stamp or stamp > fetched or published > stamp[:10]
            or (updated is not None and (not calendar_date(updated)
                or not published <= updated <= min(day, stamp[:10])))
            or row.get('basis', 'FY') not in ('FY', 'Q4')
            or row.get('currency', 'CNY') != 'CNY' or row.get('unit', '元') != '元'):
        return None
    url = row.get('url')
    if source == ANNUAL_SOURCE:
        if url is not None and url != f'https://data.eastmoney.com/stockcalendar/{symbol[:6]}.html':
            return None
    elif source != 'fuyao' or url is not None:
        return None
    return {'year': year, 'profit': value, 'published_date': published, 'updated_date': updated,
            'source': source, 'url': url, 'fetched_at': stamp}


def _annual(symbol, day, materials):
    # A series belongs to a single report/provider. Never stitch FY and Q4 or
    # fill a hole from another provider to manufacture a longer streak.
    candidates = []
    for m in materials:
        if not m.annual:
            continue
        cutoff = min(day, m.as_of or day)
        rows, seen, duplicates, bases = {}, set(), set(), set()
        for raw in m.annual:
            if not isinstance(raw, dict):
                continue
            year, published = raw.get('year'), raw.get('published_date')
            # A disclosed report missing the parent figure still establishes
            # which year is due. Do not skip it in the January-April window.
            if (type(year) is not int or not int(day[:4]) - YEARS - 1 <= year < int(cutoff[:4])
                    or raw.get('instrument_id', symbol) != symbol or raw.get('source') != m.source
                    or raw.get('period', 'annual') != 'annual' or not calendar_date(published)
                    or not f'{year}-12-31' <= published <= min(cutoff, m.fetched_at[:10])):
                continue
            if year in seen:
                duplicates.add(year)
            seen.add(year)
            row = _annual_row(symbol, cutoff, m.fetched_at, m.source, raw)
            if row:
                rows[year] = row
                bases.add(raw.get('basis', 'FY'))
        for year in duplicates:
            rows.pop(year, None)
        if seen and len(bases) <= 1:
            candidates.append((max(seen), m.source == ANNUAL_SOURCE,
                               m.fetched_at, rows, duplicates))
    year = int(day[:4])
    # Before May a newly reported year takes precedence. Thereafter do not
    # silently use a two-year-old result in place of the missing last year.
    expected = year - (2 if day[5:7] < '05' else 1)
    rows, duplicates = {}, set()
    if candidates:
        newest, _, _, rows, duplicates = max(candidates, key=lambda item: item[:3])
        expected = max(newest, expected)
    shown = [rows[y] for y in range(expected, expected - YEARS, -1) if y in rows]
    state, streak, reason = 'unknown', 0, None
    if expected not in rows:
        reason = (f'{expected} 年报有重复记录，归母净利润待核。' if expected in duplicates
                  else f'缺少可核验的 {expected} 年度归母净利润。')
    else:
        current = rows[expected]['profit']
        state = 'loss' if current < 0 else 'profit' if current > 0 else 'flat'
        if current == 0:
            reason = '最新年报归母净利润为零，盈亏连续性中断。'
        else:
            streak = 1
            for y in range(expected - 1, expected - YEARS, -1):
                if y not in rows:
                    why = '记录重复' if y in duplicates else '缺少可比年报'
                    reason = f'{y} 年{why}，连续年数只计至此。'
                    break
                if rows[y]['published_date'] > rows[y + 1]['published_date']:
                    reason = f'{y} 年报披露顺序异常，连续年数只计至此。'
                    break
                prior = rows[y]['profit']
                if prior == 0 or (prior > 0) != (current > 0):
                    break
                streak += 1
            if streak >= 2:
                state += '_streak'
            # Compare exact decimal inputs before formatting. The two bases
            # are both positive by construction.
            if state == 'profit_streak' and streak >= 3 and all(
                Decimal(str(rows[y]['profit'])) >= Decimal(str(rows[y - 1]['profit'])) * Decimal('1.20')
                for y in (expected, expected - 1)
            ):
                state = 'outstanding'
    return {'state': state, 'year': expected, 'streak': streak, 'rows': shown, 'reason': reason}


# Whole-title allowlist. The issuer of an announcement is not necessarily
# the subject of an investigation. An omitted subject is intentionally unknown.
_COMPANY = r'(?:本公司|上市公司|公司)'
_AUTHORITY = r'(?:中国证券监督管理委员会|中国证监会|证监会)'
_RECEIPT = rf'(?:收到|接到)由?{_AUTHORITY}(?:向公司)?(?:下发|出具|送达|签发|发出)?的?'
_FILING = rf'(?:{_COMPANY}被{_AUTHORITY}立案(?:调查)?|{_AUTHORITY}对{_COMPANY}立案(?:调查)?)'
_LETTER = (rf'{_COMPANY}(?:及相关人员)?'
           rf'(?:(?:收到|接到)立案告知书|{_RECEIPT}立案(?:告知书|调查通知书|通知书))')
_END = r'(?:结案|终止调查|撤销立案)'
_PATTERNS = (
    ('closed', re.compile(rf'{_FILING}(?:事项|一事|案件)?(?:已|获)?{_END}')),
    ('closure', re.compile(rf'{_COMPANY}{_RECEIPT}(?:结案通知书|终止调查通知书|终止调查决定书)')),
    ('pending', re.compile(rf'{_FILING}(?:事项|一事|案件)?(?:尚未结案|仍在调查中|尚未调查完毕|仍在进行中)')),
    ('filed', re.compile(rf'(?:{_LETTER}|{_FILING})(?:的?进展(?:情况)?)?')),
)
_EXCLUDED = re.compile(r'子公司|分公司|股东|实控人|实际控制人|董事|监事|高管|个人|问询|监管函|澄清|更正|撤回|辟谣|未收到|不予立案')


def filing_kind(title):
    if not isinstance(title, str) or not 1 <= len(title) <= 300:
        return None
    text = re.sub(r'[\s《》〈〉“”「」]', '', unicodedata.normalize('NFKC', title))
    if _EXCLUDED.search(text) or not text.endswith('公告'):
        return None
    text = re.sub(r'(?:的|暨|并)?(?:提示性|风险提示(?:性)?)?公告$', '', text.removeprefix('关于'))
    for kind, pattern in _PATTERNS:
        if pattern.fullmatch(text):
            return kind
    return None


def _notice(symbol, window, row):
    if not isinstance(row, dict):
        return None
    key, title = row.get('announcement_id'), row.get('title')
    published, url = row.get('published_date'), row.get('url')
    if (not isinstance(key, str) or not re.fullmatch('[0-9]{1,30}', key)
            or row.get('instrument_id', symbol) != symbol or row.get('source', 'cninfo') != 'cninfo'
            or row.get('official_document', True) is not True
            or not calendar_date(published) or not window.start <= published <= window.end
            or not isinstance(url, str) or len(url) > 600
            or not url.startswith('https://www.cninfo.com.cn/new/disclosure/detail?')):
        return None
    parsed = urlsplit(url)
    query = parse_qs(parsed.query, keep_blank_values=True)
    if (parsed.fragment or set(query) - {'stockCode', 'announcementId', 'announcementTime', 'orgId'}
            or query.get('stockCode') != [symbol[:6]] or query.get('announcementId') != [key]
            or query.get('announcementTime') != [published]):
        return None
    return {'announcement_id': key, 'title': title, 'kind': filing_kind(title), 'published_date': published,
            'url': url, 'source': 'cninfo', 'fetched_at': window.fetched_at}


def _investigation(symbol, day, materials):
    windows, evidence, conflicts = [], {}, set()
    for m in materials:
        if not (calendar_date(m.start) and calendar_date(m.end)
                and m.start <= m.end <= min(day, m.as_of or day, m.fetched_at[:10])):
            continue
        windows.append({'source': 'verification' if m.source == ANNUAL_SOURCE else m.source, 'start': m.start, 'end': m.end,
                        'complete': m.complete is True, 'fetched_at': m.fetched_at})
        for raw in m.notices:
            item = _notice(symbol, m, raw)
            if item:
                key = item['announcement_id']
                old = evidence.get(key)
                if old and (old['title'], old['published_date']) != (item['title'], item['published_date']):
                    conflicts.add(key)
                evidence[key] = item
    events = sorted((v for k, v in evidence.items() if v['kind'] and k not in conflicts),
                    key=lambda v: (v['published_date'], v['announcement_id']), reverse=True)
    # Do not infer an opening from a generic closing letter alone. In
    # particular, an administrative penalty or an inquiry never opens a case.
    start = min((e['published_date'] for e in events if e['kind'] != 'closure'), default=None)
    events = [e for e in events if start and e['published_date'] >= start]
    state = 'unknown'
    reason = ('已核对的标题中没有明确指向本公司的立案披露。' if windows
              else '没有可核验的巨潮公告窗口。')
    if conflicts:
        reason = '同一公告的留档内容有冲突，已排除相关记录。'
    if events:
        latest = {e['kind'] for e in events if e['published_date'] == events[0]['published_date']}
        if latest <= {'closed', 'closure'}:
            state, reason = 'closed', '已见结案或终止调查披露，不能据此判断其他案件的状态。'
        elif latest == {'pending'}:
            state, reason = 'pending', '公告明确披露当时尚未结案，后续进展以原文为准。'
        else:
            state, reason = 'filed', '有公司立案披露，是否已结案待核。'
    return {'state': state, 'events': events[:10], 'count': len(events), 'windows': windows, 'reason': reason}


def assess(symbol, day, materials):
    annual = _annual(symbol, day, materials)
    investigation = _investigation(symbol, day, materials)
    risk = []
    if annual['state'] == 'loss_streak':
        risk.append('loss_streak')
    if investigation['state'] == 'pending':
        risk.append('pending')
    return {'annual': annual, 'investigation': investigation, 'risk_reasons': risk,
            'fetched_at': max((m.fetched_at for m in materials), default=None),
            'notes': list(dict.fromkeys(m.reason for m in materials if m.reason))}
