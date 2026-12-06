"""Strict pre-session closes from each stock's original sampling generation."""
from collections import defaultdict
from datetime import datetime
import re

from app.core import published_dir
from app.services.intraday_close import _action_days, _prices
from app.services.noon_prior_events import _reference, _json, MAX_MANIFEST
from app.analytics.market_storage import safe_object

_GENERATION = re.compile(r'market-[A-Za-z0-9_-]{1,160}\Z')


def read_prior_movement(batches):
    by_origin, seen = defaultdict(list), set()
    for batch, params in batches.values():
        head = params['head']
        days = tuple(params.get('prior_days', ()))
        origin = (head['market_snapshot_id'], head['business_date'], days)
        for member in params['members']:
            symbol = member['instrument_id']
            if symbol not in seen:
                by_origin[origin].append((symbol, params['scheduled_at_ms']))
                seen.add(symbol)
    result = {}
    for (generation, basis, days), members in by_origin.items():
        unknown = {'state': 'unknown', 'reason': '缺少冻结代际内连续3至5个可比交易日的已发布收盘',
                   'basis_date': basis, 'returns_3d_pct': None, 'returns_5d_pct': None, 'closes': []}
        result.update((symbol, unknown) for symbol, _ in members)
        if not _GENERATION.fullmatch(generation) or len(days) < 4 or days[-1] != basis or list(days) != sorted(set(days)):
            continue
        root = published_dir().resolve()
        try:
            _, _, summary, _ = _reference(root, generation, basis, allow_missing_pool=True)
            manifest = _json(safe_object(root, generation + '/manifest.json'), MAX_MANIFEST)
            stamp = datetime.fromisoformat(manifest['published_at'])
            if stamp.tzinfo is None or summary.get('snapshot_id') != generation or summary.get('data_end') != basis:
                continue
            publish_ms = int(stamp.timestamp() * 1000)
            symbols = [symbol for symbol, frozen_at in members if publish_ms <= frozen_at]
            if not symbols:
                continue
            prices, manifest_sha, _ = _prices(root, generation, summary, days, symbols=symbols)
            actions, action_sha = _action_days(root, generation, summary, symbols)
        except (KeyError, ValueError, OSError, TypeError):
            continue
        if actions is None:
            continue
        for symbol in symbols:
            # A gap or corporate action stops the strictly comparable suffix.
            closes = []
            blocked = actions.get(symbol, set())
            if None in blocked:
                continue
            for day in reversed(days):
                quote = prices.get((day, symbol))
                if quote is None:
                    break
                closes.append({'date': day, 'price': quote['close']})
                if day in blocked:
                    break
            if len(closes) < 4:
                continue
            result[symbol] = {'state': 'observed', 'reason': None, 'basis_date': basis,
                'returns_3d_pct': (closes[0]['price'] / closes[3]['price'] - 1) * 100,
                'returns_5d_pct': (closes[0]['price'] / closes[5]['price'] - 1) * 100 if len(closes) >= 6 else None,
                'closes': list(reversed(closes)), 'price_basis': 'none', 'published_at': stamp.isoformat(),
                'source_id': generation, 'price_manifest_sha256': manifest_sha, 'actions_sha256': action_sha}
    return result
