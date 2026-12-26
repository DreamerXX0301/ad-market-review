"""Short, verified read path for the interactive stock chart.

This cache contains only the immutable quote projection and derived closing
events. Annotations, preferences, membership, user tasks and alerts are separate.
"""
from hashlib import sha256

from fastapi.responses import JSONResponse, Response

from app.services.chart_limits import enrich_chart_limits
from app.services.chart_read_cache import ChartReadCache, instrument_projection, recent_chart_day
from app.services.chart_transport import chart_payload
from app.services.market_source_proof import verified_price_source
from app.services.market_supplement import (
    load_supplement_with_fingerprint, verified_supplement_fingerprint,
)

_POOLS = ('public_pools', 'annual_pools', 'annual_down_pools')
_responses = ChartReadCache(entries=12, bytes_limit=24 * 1024 * 1024)


def _response(body, tag, match):
    headers = {'Cache-Control': 'private, no-cache', 'ETag': tag}
    if match == tag:
        return Response(status_code=304, headers=headers)
    return Response(body, headers=headers, media_type='application/json')


def chart_response(market, status, day, variant, build, encoding, match=None):
    generation = status.get('snapshot_id')
    proof = None
    if (encoding == 'columns-v1' and generation and isinstance(status.get('files'), list)
            and recent_chart_day(market.calendar(), status.get('data_end'), day)):
        proof = verified_price_source(market, status)
    if proof:
        key = (status.get('path'), generation, day, proof, status.get('quality'),
               tuple(status.get('warnings', ())), variant, encoding)

        def validate(evidence):
            dates, original = evidence
            current = verified_supplement_fingerprint(generation, dates=dates, fields=_POOLS)
            if current != original:
                raise ValueError('收盘事件证据已改变')

        cached = _responses.read(key, validate)
        if cached is not None and market.status().get('snapshot_id') == generation:
            return _response(*cached, match)
    chart = instrument_projection(market, status, day, variant, build)
    if (not proof or chart.get('instrument', {}).get('kind') != 'stock'
            or chart.get('as_of') != day or chart.get('snapshot_id') != generation):
        return JSONResponse(chart_payload(enrich_chart_limits(market, chart), encoding))
    raw = market.bars(variant[1], as_of=day)
    start = min((r['date'] for r in raw), default=day)
    dates = tuple(d for d in market.calendar() if start <= d <= day)
    try:
        pools, fingerprint = load_supplement_with_fingerprint(generation, dates=dates, fields=_POOLS)
    except (OSError, ValueError, TypeError):
        return JSONResponse(chart_payload(enrich_chart_limits(market, chart), encoding))
    result = JSONResponse(chart_payload(enrich_chart_limits(market, chart, pools), encoding))
    if not fingerprint or market.status().get('snapshot_id') != generation:
        return result
    # Weak because the outer GZip middleware may encode different wire bytes.
    tag = 'W/"' + sha256(result.body).hexdigest() + '"'
    _responses.remember(key, (result.body, tag), (dates, fingerprint))
    return _response(result.body, tag, match)


def price_preview(market, status, day, variant, build, encoding):
    """Reuse the very same indicators for the first 98 visible daily bars."""
    from fastapi import HTTPException

    if market.instrument(variant[1]).get('kind') != 'stock':
        raise HTTPException(422, '日 K 速览仅用于个股')
    value = instrument_projection(market, status, day, variant, build)
    if (value.get('snapshot_id') != status.get('snapshot_id') or value.get('as_of') != day
            or market.status().get('snapshot_id') != status.get('snapshot_id')):
        raise HTTPException(409, '速览期间主行情已变化')
    fields = ('date', 'open', 'high', 'low', 'close', 'volume', 'amount', 'change_pct',
              'ma5', 'ma10', 'ma20', 'ma30', 'ma60', 'ma250')
    result = {key: value.get(key) for key in (
        'instrument', 'period', 'snapshot_id', 'as_of', 'price_basis', 'requested_price_basis',
        'requested_indicator_continuity', 'indicator_continuity')}
    result['view'] = 'prices'
    result['bars'] = [{key: row.get(key) for key in fields} for row in value['bars'][-98:]]
    return JSONResponse(chart_payload(result, encoding), headers={'Cache-Control': 'no-store'})
