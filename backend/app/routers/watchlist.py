"""Personal watchlist routes, independent of strategy tracking lifecycles."""
from fastapi import APIRouter, Body, Query
from fastapi.responses import JSONResponse
from app.services import watchlist

router = APIRouter(prefix='/api/v1/watchlist', tags=['watchlist'])


@router.get('')
def list_items(query: str = Query('', max_length=200)):
    return JSONResponse(watchlist.list_items(query))


@router.get('/ids')
def list_ids():
    return watchlist.list_ids()


@router.get('/line-alerts')
def line_alerts(as_of: str | None = None, limit: int = Query(100, ge=1, le=1000), scope: str = 'all'):
    from app.services.market_alerts import list_alerts
    return list_alerts(as_of, limit, scope)


@router.get('/line-alerts/summary')
def line_alert_summary():
    from app.services.market_alerts import alert_summary
    return alert_summary()


@router.get('/bell-summary')
def bell_summary():
    from app.services.market_alerts import bell_summary
    return bell_summary()


@router.post('/bell-read')
def bell_read(payload: dict = Body(...)):
    from app.services.market_alerts import bell_read
    return bell_read(payload)


@router.post('/line-alerts/evaluate')
def evaluate_lines(payload: dict = Body(default={})):
    from app.services.line_alerts import create_check
    return create_check(payload)


@router.post('')
def add_item(payload: dict = Body(...)):
    return watchlist.add_item(payload)


@router.delete('/{instrument_id}')
def remove_item(instrument_id: str):
    return watchlist.remove_item(instrument_id)
