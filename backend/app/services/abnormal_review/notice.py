"""Resolve a two-sided Beijing disclosure only with an unambiguous issuer statement."""
from __future__ import annotations

from datetime import date
import hashlib
import re
import unicodedata

from fastapi import HTTPException

from app.adapters.abnormal_public import issuer_notice
from app.services.ai_attachments import _pdf

LIMIT = 8
_DATE = r'(\d{4})[年/](\d{1,2})[月/](\d{1,2})日?'
_STATEMENT = re.compile(
    r'公司股票连续(\d{1,2})个交易日\(?'
    + _DATE + r'(?:至|[-—])' + _DATE
    + r'\)?内日收盘价(涨|跌)幅偏离值累计达到([+-]?\d{1,4}(?:\.\d{1,4})?)%')


def parse(event, text):
    text = ''.join(unicodedata.normalize('NFKC', text).split())
    codes = re.findall(r'证券代码:(\d{6})(?!\d)', text)
    matches = list(_STATEMENT.finditer(text))
    if (event['rule'] not in ('bj_10', 'bj_30') or not event['instrument_id'].endswith('.BJ')
            or codes != [event['instrument_id'][:6]] or '股票交易严重异常波动公告' not in text
            or '属于股票交易严重异常波动情形' not in text or len(matches) != 1):
        raise ValueError('北交所公告主体或异动原因不明确')
    count, y1, m1, d1, y2, m2, d2, move, number = matches[0].groups()
    start = date(int(y1), int(m1), int(d1)).isoformat()
    end = date(int(y2), int(m2), int(d2)).isoformat()
    window = event['window']
    threshold = {10: {'涨': 150, '跌': -60}, 30: {'涨': 300, '跌': -75}}[window][move]
    measured = float(number)
    if (end != event['trigger_date'] or start > end or not 1 <= int(count) <= window
            or move == '涨' and measured < 0 or move == '跌' and number.startswith('+')
            or abs(measured) < abs(threshold)):
        raise ValueError('北交所公告区间、方向或数值与上榜规则不符')
    return {'period_start': start, 'measured_pct': abs(measured) * (1 if move == '涨' else -1),
            'label': f'北交所{window}日{move}幅偏离 {threshold:+d}%', 'threshold_pct': threshold,
            'direction': 'up' if move == '涨' else 'down'}


def confirm(event, guard):
    payload, url = issuer_notice(event['instrument_id'], event['trigger_date'], guard=guard)
    try:
        text = _pdf(payload)['text']
    except HTTPException:
        raise ValueError('北交所公告正文未能核验') from None
    return {**event, **parse(event, text), 'source': 'cninfo', 'document_url': url,
            'matched_source_type': event['source_type'], 'source_type': '股票交易严重异常波动公告',
            'document_sha256': hashlib.sha256(payload).hexdigest()}
