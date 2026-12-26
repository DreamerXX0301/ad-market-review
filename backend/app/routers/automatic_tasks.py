"""Configuration only; GET/PUT never schedule, fetch or run a task."""
from fastapi import APIRouter, Body
from app.services import automatic_tasks as service, news_plan

router = APIRouter(prefix='/api/v1/settings/automatic-tasks', tags=['settings'])


@router.get('')
def settings():
    return service.read_settings()


@router.put('')
def configure(payload: dict = Body(...)):
    return service.configure(payload)


@router.get('/news')
def news_settings():
    return news_plan.read_settings()


@router.put('/news')
def configure_news(payload: dict = Body(...)):
    return news_plan.configure(payload)
