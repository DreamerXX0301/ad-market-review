"""Read-only monitoring views, explicit settings and explicit read receipts."""
from fastapi import APIRouter, Body, Query
from app.services import intraday_monitor as service

router = APIRouter(prefix='/api/v1/intraday-monitor', tags=['intraday-monitor'])


@router.get('')
def view(view: str = Query('full', pattern='^(full|summary|observation)$')):
    return service.read_view(view)


@router.get('/summary')
def summary(event_type: str | None = Query(None, alias='type')):
    return service.read_summary(event_type)


@router.get('/revision')
def revision():
    return service.read_revision()


@router.get('/pressure')
def pressure(date: str | None = None):
    from fastapi.responses import JSONResponse
    from app.services.intraday_monitor_pressure import read_pressure

    return JSONResponse(read_pressure(date), headers={'Cache-Control': 'no-store'})


@router.get('/board-observations')
def board_observations(date: str | None = None, mode: str = 'auto'):
    from app.services.intraday_board_changes import read_monitor_boards

    return read_monitor_boards(date, mode)


@router.get('/core-plan')
def core_plan(date: str | None = None, view: str = Query('today', pattern='^(today|next)$')):
    from app.services.intraday_core_plan import read_core_plan

    return read_core_plan(date, view=view)


@router.get('/events')
def events(date: str | None = None, limit: int = Query(200, ge=1, le=500),
           event_type: str | None = Query(None, alias='type'), origin: str | None = None,
           scope: str = Query('recent', pattern='^(recent|day)$')):
    return service.read_events(date, limit, event_type, origin, scope=scope)


@router.put('/settings')
def settings(payload: dict = Body(...)):
    return service.save_settings(payload)


@router.post('/events/read')
def read(payload: dict = Body(...)):
    """Acknowledge explicit events, optionally bound to the displayed sampling version."""
    return service.mark_read(payload)
