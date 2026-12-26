"""One bounded public-page / provider read per board, only from the worker."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import httpx

from app import core
from app.services import source_service
from app.services.fuyao_review.fields import check, rows, stock, timestamp, china_day
from .model import LIMIT, checked_items

THS_PATH = '/api/a-share/special-data/hot-stock-list'
EM_URL = 'https://emappdata.eastmoney.com/stockrank/getAllCurrentList'
CLS_URL = 'https://api3.cls.cn/quote/toplist'


def _result(source, records, evidence, observed=None):
    # Some responses ignore pageSize. Validate the complete bounded payload
    # (including duplicate codes/ranks), then archive only the common top 30.
    return {'items': checked_items(source, records)[:LIMIT], 'source_ms': observed,
            'received_ms': core.now_ms(), 'source_sha256': evidence, 'error': None}


def ths(plan, guard):
    if not plan['credential_hash']:
        return empty(plan['ths_gap'])
    client, revision = source_service._session('fuyao')
    check(core.digest(revision) == plan['credential_hash'], '同花顺授权已变更')
    body = client.request(THS_PATH, {'period': 'hour', 'limit': 30}, before_attempt=guard,
                          max_attempts=1, timeout=10)
    check(isinstance(body, dict) and body.get('code') == 0 and isinstance(body.get('data'), dict))
    check(not client.key or client.key not in core.dumps(body), '同花顺响应含敏感字段，已拒绝留存')
    data = body['data']
    observed = timestamp(data.get('timestamp'), True)
    observed_day = china_day(observed)
    check(observed_day == plan['date'], f'同花顺小时榜日期为 {observed_day}，与本档日期不符')
    check(-60_000 <= core.now_ms() - observed <= 3_600_000, '同花顺返回的小时榜时间不在本次范围内')
    records = [{'instrument_id': stock(item), 'name': item.get('name'), 'rank': item.get('rank'),
                'heat': item.get('heat')} for item in rows(data, 'item', 30)]
    return _result('ths', records, core.digest(body), observed)


def eastmoney(payload):
    # Only the ranking endpoint is required. Local published closes are joined by code.
    check(isinstance(payload, dict) and payload.get('code') == 0 and payload.get('status') == 0)
    records = []
    for item in rows(payload, 'data', 100):
        value = item.get('sc')
        check(isinstance(value, str) and re.fullmatch(r'(?:SH|SZ|BJ)[0-9]{6}', value),
              '东方财富证券代码无效')
        records.append({'instrument_id': value[2:] + '.' + value[:2], 'rank': item.get('rk')})
    return _result('em', records, core.digest(payload))


def em(plan, guard):
    guard()
    # Public stockrank page identifiers, not a user account or a session.
    response = httpx.post(EM_URL, json={'appId': 'appId01', 'globalId': '786e4c21-70dc-435a-93bb-38',
                                        'marketType': '', 'pageNo': 1, 'pageSize': LIMIT},
                          timeout=10, follow_redirects=False)
    response.raise_for_status()
    check(len(response.content) < 512 * 1024)
    return eastmoney(response.json())


def cls_page(html):
    from bs4 import BeautifulSoup
    check(0 < len(html) <= 2 * 1024 * 1024, '财联社热股榜页面大小异常')
    page = BeautifulSoup(html.decode('utf-8'), 'html.parser')
    records = []
    # The article ranking and related stocks use the same styling. Only read
    # the primary stock name/link inside each hot-stock row.
    for item in page.select('.hot-list-box > .hot-list-item'):
        ranks = item.select('.hot-number')
        names = item.select('.hot-list-right-box > .openapp[data-openapplink] .w-46p')
        check(len(ranks) == len(names) == 1, '财联社热股榜行无法核验')
        rank = ranks[0].get_text(strip=True)
        link = names[0].find_parent(attrs={'data-openapplink': True})
        match = re.fullmatch(r'cailianpressopen://open\?stock_id=(sh|sz|bj)([0-9]{6})',
                             link['data-openapplink'] if link else '')
        check(match and re.fullmatch('[0-9]{1,2}', rank), '财联社股票身份或名次无法核验')
        records.append({'instrument_id': match[2] + '.' + match[1].upper(),
                        'rank': int(rank), 'name': names[0].get_text(strip=True)})
    return _result('cls', records, hashlib.sha256(html).hexdigest())


def browser():
    names = ['google-chrome', 'chromium', 'chromium-browser', 'msedge']
    candidates = [shutil.which(name) for name in names]
    if sys.platform == 'win32':
        for var in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'):
            if os.environ.get(var):
                candidates.extend(Path(os.environ[var]) / rel for rel in
                                  ('Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'))
    return next((str(p) for p in candidates if p and Path(p).is_file() and os.access(p, os.X_OK)), None)


def _render(command, guard):
    guard()
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=22, check=False)
    check(result.returncode == 0 and result.stdout.strip(), '财联社公开热股榜暂时无法打开')
    return cls_page(result.stdout)


def cls(plan, guard):
    # A worker already sandboxed on macOS cannot start another Chromium
    # sandbox. Use the system's non-persistent WebKit session there.
    if sys.platform == 'darwin':
        script = Path(__file__).with_name('cls_webkit.js')
        return _render(['/usr/bin/osascript', '-l', 'JavaScript', str(script), CLS_URL], guard)
    executable = browser()
    check(executable, '财联社公开热股榜需要本机 Chrome、Chromium 或 Edge')
    with tempfile.TemporaryDirectory(prefix='stock-popularity-', ignore_cleanup_errors=True) as profile:
        return _render(
            [executable, '--headless', '--no-first-run', '--disable-sync', '--disable-background-networking',
             '--disable-extensions', '--disable-default-apps', '--disable-component-update', '--disable-gpu',
             '--user-data-dir=' + profile, '--virtual-time-budget=9000', '--dump-dom', CLS_URL], guard)


def empty(reason):
    return {'items': [], 'received_ms': core.now_ms(), 'source_ms': None, 'source_sha256': None,
            'error': reason}
