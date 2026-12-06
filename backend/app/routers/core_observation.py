"""Independent core research; remote preparation requires an explicit worker task."""
from fastapi import APIRouter, Body, Query
from app.services import core_observation as service

router = APIRouter(prefix='/api/v1/core-observation', tags=['core-observation'])


@router.get('')
def view(date: str | None = None):
    return service.read_view(date)


@router.get('/pool')
def pool(date: str | None = None):
    return service.read_pool(date)


@router.post('/pool')
def add(payload: dict = Body(...)):
    return service.create_candidate(payload)


@router.post('/pool/{candidate_id}/events')
def revise(candidate_id: str, payload: dict = Body(...)):
    return service.revise_candidate(candidate_id, payload)


@router.get('/pool/{candidate_id}/history')
def history(candidate_id: str, limit: int = Query(100, ge=1, le=500)):
    return service.read_history(candidate_id, limit)


@router.get('/sampling/settings')
def sampling_settings():
    from app.services.core_observation_sampling import read_settings
    return read_settings()


@router.put('/sampling/settings')
def save_sampling_settings(payload: dict = Body(...)):
    from app.services.core_observation_sampling import save_settings
    return save_settings(payload)


@router.post('/sampling/prepare')
def prepare_sampling_calendar(payload: dict = Body(...)):
    from app.services.core_observation_sampling import prepare_calendar
    return prepare_calendar(payload)


@router.get('/discovery')
def discovery(date: str | None = None):
    from app.services.core_observation_discovery import read_discovery
    return read_discovery(date)


@router.post('/discovery/{discovery_id}/accept')
def accept_discovery(discovery_id: str, payload: dict = Body(...)):
    from app.services.core_observation_discovery import accept
    return accept(discovery_id, payload)


@router.get('/revision')
def revision(date: str | None = Query(None, min_length=10, max_length=10, pattern=r'^\d{4}-\d{2}-\d{2}$')):
    return service.read_revision(date)


@router.get('/alerts')
def alerts(
    date: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    event_id: str | None = Query(None, min_length=1, max_length=128),
    instrument_id: str | None = Query(None, pattern=r'^\d{6}\.(SH|SZ)$'),
):
    from app.services.core_observation_alerts import read_events
    return read_events(date, limit, event_id=event_id, instrument_id=instrument_id)


@router.get('/alerts/summary')
def alert_summary():
    from app.services.core_observation_alerts import read_summary
    return read_summary()


@router.post('/alerts/read')
def read_alerts(payload: dict = Body(...)):
    from app.services.core_observation_alerts import mark_read
    return mark_read(payload)


@router.get('/auction')
def auction(date: str | None = None):
    from app.services.core_observation_auction import read_view
    return read_view(date)


@router.get('/auction/settings')
def auction_settings():
    from app.services.core_observation_auction import read_settings
    return read_settings()


@router.put('/auction/settings')
def save_auction_settings(payload: dict = Body(...)):
    from app.services.core_observation_auction import save_settings
    return save_settings(payload)
