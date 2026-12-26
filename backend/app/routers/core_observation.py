"""Independent core research; remote preparation requires an explicit worker task."""
from fastapi import APIRouter, Body, HTTPException, Query
from app.routers.core_pulse import router as pulse_router
from app.services import core_observation as service, core_observation_manual as manual

router = APIRouter(prefix='/api/v1/core-observation', tags=['core-observation'])
router.include_router(pulse_router)


@router.get('')
def view(date: str | None = None):
    return service.read_view(date)


@router.get('/pool')
def pool(date: str | None = None):
    return service.read_pool(date)


@router.post('/pool')
def add(payload: dict = Body(...)):
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


@router.post('/pool/{candidate_id}/events')
def revise(candidate_id: str, payload: dict = Body(...)):
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


@router.get('/pool/{candidate_id}/history')
def history(candidate_id: str, limit: int = Query(100, ge=1, le=500)):
    return service.read_history(candidate_id, limit)


@router.get('/sampling/settings')
def sampling_settings():
    from app.services.core_observation_sampling import read_settings
    return read_settings()


@router.put('/sampling/settings')
def save_sampling_settings(payload: dict = Body(...)):
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


@router.post('/sampling/prepare')
def prepare_sampling_calendar(payload: dict = Body(...)):
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


@router.get('/discovery')
def discovery(date: str | None = None):
    from app.services.core_observation_discovery import read_discovery
    return read_discovery(date)


@router.post('/discovery/{discovery_id}/accept')
def accept_discovery(discovery_id: str, payload: dict = Body(...)):
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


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
    raise HTTPException(410, '旧核心研究入口仅保留历史读取，请使用手动核心观察')


@router.get('/manual-pool')
def manual_pool():
    return manual.read_pool()


@router.post('/manual-pool')
def add_manual_stock(payload: dict = Body(...)):
    return manual.add_stock(payload)


@router.post('/manual-pool/collect')
def collect_manual_stocks(payload: dict = Body(...)):
    return manual.collect_stocks(payload)


@router.patch('/manual-pool/{instrument_id}')
def update_manual_stock(instrument_id: str, payload: dict = Body(...)):
    manual._require_revision(payload, ('group_ids',))
    return manual.update_stock(instrument_id, payload['revision'], payload['group_ids'])


@router.delete('/manual-pool/{instrument_id}')
def delete_manual_stock(instrument_id: str, revision: int = Query(..., ge=0)):
    return manual.update_stock(instrument_id, revision, delete=True)


@router.post('/manual-groups')
def add_manual_group(payload: dict = Body(...)):
    manual._require_revision(payload, ('name',))
    return manual.edit_group(payload['revision'], operation='add', name=payload['name'])


@router.patch('/manual-groups/{group_id}')
def update_manual_group(group_id: str, payload: dict = Body(...)):
    manual._require_revision(payload, ('name',))
    return manual.edit_group(payload['revision'], operation='rename', group_id=group_id, name=payload['name'])


@router.delete('/manual-groups/{group_id}')
def delete_manual_group(group_id: str, revision: int = Query(..., ge=0)):
    return manual.edit_group(revision, operation='delete', group_id=group_id)


@router.get('/manual-settings')
def manual_settings():
    return manual.read_settings()


@router.put('/manual-settings')
def save_manual_settings(payload: dict = Body(...)):
    return manual.save_settings(payload)


@router.get('/manual-session-revision')
def manual_session_revision(date: str | None = None):
    from app.services.core_observation_manual_session import revision
    return revision(date)


@router.get('/manual-cadence')
def manual_cadence(date: str):
    from app.services.core_observation_manual_session import cadence
    return cadence(date)


@router.get('/manual-session')
def manual_session(date: str | None = None, compact: bool = False, slot: str | None = None,
                   roster: bool = False, proof: str | None = None):
    from app.services.core_observation_manual_session import read
    if roster and slot is not None:
        raise HTTPException(422, '单档明细请用原档查询')
    if proof is not None and (not roster or not manual.STOCK_CODE.fullmatch(proof)):
        raise HTTPException(422, '单股依据须指定名单及完整个股代码')
    if roster:
        return read(date, compact=True, roster=True, proof=proof)
    return read(date, compact=compact or bool(slot), detail=slot)


@router.get('/manual-suggestions')
def manual_suggestions(date: str | None = None, cutoff: str | None = None):
    from app.services.core_observation_manual_suggestions import read
    return read(date, cutoff)


@router.post('/manual-suggestions/adopt')
def adopt_manual_suggestion(payload: dict = Body(...)):
    from app.services.core_observation_manual_suggestions import adopt
    return adopt(payload)
