"""Checks shared by the reviewed public endpoints. Never echo untrusted fields in errors."""
from __future__ import annotations

import math
import re
from datetime import date, datetime
from html.parser import HTMLParser
from urllib.parse import urlsplit

from app.services.sync_clock import CHINA

STOCK = re.compile(r'[0-9]{6}\.(?:SH|SZ|BJ)')


class Invalid(ValueError):
    """A concise, local explanation suitable for the review panel."""


def check(condition, reason='来源字段或范围未通过核验'):
    if not condition:
        raise Invalid(reason)


def rows(data, key='items', limit=1000):
    found = data.get(key)
    check(isinstance(found, list) and len(found) <= limit and all(isinstance(x, dict) for x in found))
    return found


def unique(items, key='id'):
    check(len({row[key] for row in items}) == len(items), '来源返回了重复记录，未覆盖原数据')
    return items


def text(value, limit=240, *, required=False):
    if value is None and not required:
        return None
    check(isinstance(value, str) and len(value) <= limit)
    value = value.strip()
    check(value or not required)
    return value or None


def digits(value):
    check(isinstance(value, str) and re.fullmatch('[0-9]{1,40}', value))
    return value


def number(value, *, integer=False, positive=False, required=False):
    if value is None and not required:
        return None
    check(type(value) is int or (not integer and type(value) is float and math.isfinite(value)))
    check(abs(value) < 2 ** 53 and (not positive or value > 0))
    return value


def timestamp(value, required=False):
    if value is not None or required:
        check(type(value) is int and 946684800000 <= value < 4102444800000)
    return value


def china_day(value):
    return datetime.fromtimestamp(timestamp(value, True) / 1000, CHINA).date().isoformat()


def iso_day(value):
    check(isinstance(value, str) and len(value) == 10 and date.fromisoformat(value).isoformat() == value)
    return value


def stock(item):
    code = item.get('thscode')
    check(isinstance(code, str) and STOCK.fullmatch(code) and item.get('ticker', code[:6]) == code[:6],
          '来源股票标识不一致')
    return code


def url(value):
    """Only provider pages can be opened by a user. Never follow these from the worker."""
    if not value or not isinstance(value, str) or len(value) > 2048 or re.search(r'[\s\\\x00-\x1f]', value):
        return None
    try:
        parts = urlsplit(value)
        if (parts.scheme in ('http', 'https') and not parts.username and not parts.password and
                re.fullmatch(r'(?:[a-z0-9-]+\.)*10jqka\.com\.cn', parts.netloc, re.I)):
            return value
    except ValueError:
        pass
    return None


class _PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ignore = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template', 'iframe', 'svg'):
            self.ignore += 1
        elif not self.ignore and tag in ('br', 'p', 'div', 'li', 'tr', 'section'):
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'template', 'iframe', 'svg'):
            self.ignore = max(0, self.ignore - 1)
        elif not self.ignore and tag in ('p', 'div', 'li', 'tr', 'section'):
            self.parts.append('\n')

    def handle_data(self, data):
        if not self.ignore:
            self.parts.append(data)


def plain(value):
    if not value:
        return None
    parser = _PlainText()
    parser.feed(text(value, 500_000, required=True))
    parser.close()
    result = '\n'.join(line.strip() for line in ''.join(parser.parts).splitlines() if line.strip())
    return text(result, 100_000)
