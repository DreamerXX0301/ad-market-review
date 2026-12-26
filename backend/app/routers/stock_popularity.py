"""Hourly local stock popularity and opt-in worker settings."""
from fastapi import APIRouter, Query, Response

from app.services.stock_popularity import jobs, read

router = APIRouter(prefix='/api/v1/market/stock-popularity', tags=['stock-popularity'])


@router.get('')
def popularity(response: Response, date: str = Query(max_length=10), slot: str | None = Query(None, max_length=16)):
    response.headers['Cache-Control'] = 'private, no-store'
    return read.read(date, slot)


@router.post('/jobs')
def submit(body: jobs.Request):
    return jobs.create(body)


@router.put('/plan')
def plan(body: jobs.Plan):
    return jobs.configure(body)
