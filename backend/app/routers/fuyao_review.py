"""Private, explicitly requested Hithink review material."""
from fastapi import APIRouter, Query, Response

from app.services.fuyao_review.jobs import ReviewRequest, create, read

router = APIRouter(prefix='/api/v1/market/fuyao-review', tags=['fuyao-review'])


@router.get('')
def view(response: Response, scope: str = Query(max_length=20), date: str | None = Query(None, max_length=10),
         instrument_id: str | None = Query(None, max_length=12), section: str | None = Query(None, max_length=20),
         view: str | None = Query(None, max_length=12)):
    response.headers['Cache-Control'] = 'private, no-store'
    return read(scope, date, instrument_id, section, view=view)


@router.post('/jobs')
def submit(body: ReviewRequest):
    return create(body)
