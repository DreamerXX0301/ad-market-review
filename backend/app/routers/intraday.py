"""Intraday snapshot reads, capture requests, and local automation settings."""
from typing import Literal

from fastapi import APIRouter, Body, Query
from fastapi.responses import JSONResponse

from app.services import intraday_read_views, intraday_service
from app.services.pane_read_cache import with_historical_cache

router = APIRouter(prefix='/api/v1/market/intraday', tags=['intraday'])


@router.get('')
@with_historical_cache
def view(date: str | None = None, view: Literal['full', 'timeline', 'frames'] = 'full'):
    reader = {'full': intraday_read_views.read_full, 'timeline': intraday_read_views.read_timeline,
              'frames': intraday_read_views.read_frames}[view]
    result = reader(date)
    # These readers produce JSON primitives from verified stored projections.
    # Avoid FastAPI recursively copying the large tree before encoding it again.
    return JSONResponse(content=result)


@router.get('/progress')
def progress(date: str):
    from app.services.intraday_preview import read
    return JSONResponse(content=read(intraday_service.day_value(date), intraday_service.now_china()),
                        headers={'Cache-Control': 'no-store'})


@router.get('/slot')
@with_historical_cache
def slot(date: str, slot: str = Query(min_length=1, max_length=30),
         snapshot_id: str = Query(min_length=1, max_length=128)):
    return JSONResponse(content=intraday_read_views.read_slot(date, slot, snapshot_id))


@router.get('/direction-limit-history')
def direction_limit_history(date: str, slot: str = Query(min_length=1, max_length=30),
                            snapshot_id: str = Query(min_length=1, max_length=128)):
    from app.services.intraday_direction_limit_history import read

    return JSONResponse(content=read(date, slot, snapshot_id))


@router.get('/mainline')
def mainline(date: str, slot: str | None = Query(None, max_length=30),
             snapshot_id: str | None = Query(None, max_length=128),
             view: str = Query('archive', pattern='^(archive|tracking)$'),
             risk_scope: Literal['summary', 'all'] = 'summary'):
    from app.services.intraday_mainline import read

    return JSONResponse(content=read(date, slot, snapshot_id, tracking=view == 'tracking',
                                     full_risks=risk_scope == 'all'))


@router.get('/mainline/review')
def mainline_review(date: str, snapshot_id: str = Query(min_length=1, max_length=128),
                    slot: Literal['close'] = 'close', view: Literal['full', 'desk'] = 'full'):
    from app.services.mainline_review import read

    return JSONResponse(content=read(date, snapshot_id, desk=True) if view == 'desk' else read(date, snapshot_id))


@router.get('/mainline/theme-windows')
def theme_windows(date: str | None = None):
    from app.services.review_theme_windows import read

    return JSONResponse(content=read(date))


@router.get('/mainline/theme-history')
def theme_history(date: str, slot: str = Query(min_length=1, max_length=30),
                  snapshot_id: str = Query(min_length=1, max_length=128),
                  key: list[str] | None = Query(None, max_length=6)):
    from app.services.review_theme_history import read

    return JSONResponse(content=read(date, slot, snapshot_id, key or []))


@router.get('/mainline/activity-notices')
def mainline_activity_notices(date: str):
    from app.services.intraday_mainline_activity import live

    return live(date)


@router.get('/mainline/directions')
def mainline_directions(date: str, slot: str = Query(max_length=30),
                        snapshot_id: str = Query(max_length=128), q: str = Query('', max_length=80),
                        page: int = Query(1, ge=1, le=100), early: bool = False):
    from app.services.intraday_mainline import read_directions

    return read_directions(date, slot, snapshot_id, q.strip(), page, early=early)


@router.get('/mainline/day-events')
def mainline_day_events(date: str, slot: str = Query(max_length=30),
                        snapshot_id: str | None = Query(None, max_length=128)):
    from app.services.intraday_mainline import read_day_events

    return read_day_events(date, slot, snapshot_id)


@router.get('/mainline/direction')
def mainline_direction(date: str, slot: str = Query(max_length=30),
                       snapshot_id: str = Query(max_length=128), topic: str = Query(max_length=96),
                       round_id: str | None = Query(None, max_length=32),
                       page: int = Query(1, ge=1, le=1000), event_page: int = Query(1, ge=1, le=1000),
                       q: str = Query('', max_length=80),
                       member_filter: Literal['all', 'core', 'independent', 'board'] = 'all',
                       sort_by: Literal['native', 'name', 'change_pct', 'amount', 'same_slot_ratio', 'role',
                                        'first_at', 'last_at', 'board', 'independent', 'affiliations',
                                        'other_count'] = 'native',
                       sort_direction: Literal['asc', 'desc'] | None = None,
                       event_filter: Literal['all', 'stage', 'person', 'risk'] = 'all'):
    from app.services.intraday_mainline import read_direction

    return read_direction(date, slot, snapshot_id, topic, round_id, page, event_page,
                          q=q.strip(), member_filter=member_filter, sort_by=sort_by,
                          sort_direction=sort_direction, event_filter=event_filter)


@router.post('/jobs')
def create(payload: dict = Body(...)):
    return intraday_service.create_capture(payload)


@router.get('/automation')
def automation():
    return intraday_service.read_automation()


@router.put('/automation')
def configure(payload: dict = Body(...)):
    return intraday_service.configure_automation(payload)


@router.get('/history')
def history(date: str, slot: str, symbols: str = Query(min_length=9, max_length=320)):
    from app.services.intraday_stock_detail import read_history
    return read_history(date, slot, symbols)


@router.get('/members')
def members(date: str, slot: str, snapshot_id: str, topic_code: str, board: str = 'all',
            page: int = Query(1, ge=1, le=10000), limit: int = Query(30, ge=1, le=32),
            sort: str = 'change_pct', direction: str = 'desc',
            query: str = Query('', max_length=80), pool: Literal['all', 'sealed', 'broken'] = 'all'):
    from app.services.intraday_members import read_members

    return read_members(date, slot, snapshot_id, topic_code, board=board, page=page, limit=limit,
                        sort=sort, direction=direction, query=query, pool=pool)


@router.get('/quotes/{snapshot_id}/{symbol}')
def stock_quote(snapshot_id: str, symbol: str):
    from app.services.intraday_stock_detail import read_quote
    return read_quote(snapshot_id, symbol)


@router.get('/auction-reference')
def auction_reference(date: str):
    from app.services.intraday_auction_reference import read_auction_reference
    return read_auction_reference(date)
