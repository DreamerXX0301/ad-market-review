"""Read-only API for local news archives and verified calendar sources."""
from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.services import news_events, news_search, news_timeline
from app.services.pane_read_cache import with_historical_cache

router = APIRouter(prefix='/api/v1/market/news-events', tags=['news-events'])


@router.get('')
@with_historical_cache
def view(date: str | None = None):
    return JSONResponse(news_events.read_view(date), headers={'Cache-Control': 'no-store'})


@router.get('/calendar')
@with_historical_cache
def calendar(date: str | None = None, days: int = 7):
    return JSONResponse(news_events.read_calendar(date, days))


@router.get('/sectors')
def sectors(date: str, previous: bool = False):
    from app.services.news_sectors import directory
    return JSONResponse(directory(date, previous), headers={'Cache-Control': 'no-store'})


@router.get('/sector-moves')
def sector_moves(date: str, topic_code: str, snapshot_id: str):
    from app.services.news_sectors import moves
    return JSONResponse(moves(date, topic_code, snapshot_id), headers={'Cache-Control': 'no-store'})


@router.get('/status')
def news_status(date: str | None = None):
    return JSONResponse(news_timeline.status(date), headers={'Cache-Control': 'no-store'})


@router.get('/search')
def search(query: str, date: str | None = None, days: int = 5, include_late: bool = False,
           include_links: bool = True, on_day: str | None = None, offset: int = 0,
           limit: int = 50, revision: str | None = None):
    return JSONResponse(news_search.search(query, date, days=days, include_late=include_late,
        include_links=include_links, on_day=on_day, offset=offset, limit=limit, revision=revision),
        headers={'Cache-Control': 'no-store'})


@router.get('/timeline')
def timeline(date: str | None = None, scope: str = 'day', include_late: bool = False,
             as_of: str | None = None, offset: int = 0, limit: int = news_timeline.MAX_PAGE,
             revision: str | None = None, batch_id: int | None = None, recovery_id: str | None = None):
    return JSONResponse(news_timeline.timeline(date, scope=scope, include_late=include_late,
        as_of=as_of, offset=offset, limit=limit, revision=revision, batch_id=batch_id, recovery_id=recovery_id),
        headers={'Cache-Control': 'no-store'})
