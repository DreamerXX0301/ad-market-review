"""One short CNInfo page for an open stock chart. Manual research keeps its own budget."""
from __future__ import annotations

from datetime import date, timedelta
import re
import time

from app.adapters.providers import ProviderError
from app.adapters.research_budget import ResearchPublicBudget
from app.adapters.research_public import ResearchPublicClient

SOURCE = 'cninfo'
IDENTITIES = '/new/data/szse_stock.json'
BUDGET = {'public_max_http_attempts': 2, 'public_deadline_seconds': 4,
          'public_timeout_seconds': 2, 'public_max_response_bytes': 4 * 1024 ** 2}
# The sole worker retains just one public identifier directory, never user searches.
_directory: tuple[float, dict] | None = None


def spec(day):
    return {'source': SOURCE, 'start': (date.fromisoformat(day) - timedelta(days=29)).isoformat(),
            'end': day, 'max_pages': 1, 'page_size': 30, 'budget': dict(BUDGET)}


def _index(mapping):
    rows = mapping.get('stockList')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 20_000:
        raise ProviderError('巨潮证券名录不可核验')
    index = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ProviderError('巨潮证券名录格式异常')
        code, org = row.get('code'), row.get('orgId')
        if not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code):
            continue
        # Preserve ambiguity. A duplicate with a different or missing orgId
        # must never turn into a unique match by dropping the bad row.
        if not isinstance(org, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', org):
            org = None
        index[code] = org if index.get(code, org) == org else None
    if not index:
        raise ProviderError('巨潮证券名录缺少可用记录')
    return index


def issuer_index(fetch):
    """Reuse only CNInfo's public code directory, never per-stock results."""
    global _directory
    if not _directory or not 0 <= time.monotonic() - _directory[0] < 3600:
        index = _index(fetch('cninfo', IDENTITIES))
        _directory = (time.monotonic(), index)
    return _directory[1]


def collect(symbol, day, *, guard, transport=None):
    request = spec(day)

    class RecentClient(ResearchPublicClient):
        def request(self, host, path, **kwargs):
            guard()
            if path != IDENTITIES:
                return super().request(host, path, **kwargs)
            code = symbol[:6]
            return {'stockList': [{'code': code, 'orgId': issuer_index(super().request).get(code)}]}

    client = RecentClient(transport=transport, budget=ResearchPublicBudget(request['budget']), retry=False)
    body = client.announcements(symbol, request['start'], request['end'], max_pages=request['max_pages'])
    # The original page is retained once. The public parser also attaches
    # a redundant copy of each raw record to the corresponding item.
    for item in body['items']:
        item.pop('raw', None)
    return body
