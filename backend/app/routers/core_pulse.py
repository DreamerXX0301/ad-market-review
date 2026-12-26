"""A bounded, read-only workspace under core-observation. No API starts collection."""

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse

from app.services.core_pulse import (
    book,
    brief,
    dashboard,
    desk,
    detail,
    observations,
    replay_cache,
    roles,
    rotation,
    strength,
    tracking,
    trial,
)
from app.services.core_pulse.sources import SLOTS, _day

router = APIRouter(prefix="/pulse")
TOPIC = r"^[A-Za-z0-9._-]{1,32}$"


def read(fn, *args, **kwargs):
    try:
        return JSONResponse(fn(*args, **kwargs), headers={"Cache-Control": "private, no-store"})
    except (OSError, ValueError) as exc:
        raise HTTPException(422, "观察参数或本地证据无法核验，请检查日期、档位和来源完整性") from exc


def selected(date, slot, *, replay=False):
    if not _day(date) or slot not in (*SLOTS, "latest"):
        raise HTTPException(422, "请选择有效的交易日和档位")
    try:
        return book.collect(date, slot, replay=replay)
    except ValueError as exc:
        raise HTTPException(422, "观察日或时点无效") from exc


@router.get("/clock")
def clock(date: str | None = None):
    return read(desk.clock, date)


@router.get("/overview")
def overview(
    date: str,
    slot: str = "latest",
    with_topic: bool = False,
    with_rotation: bool = False,
    with_replay: bool = False,
    replay_code: str | None = Query(None, pattern=TOPIC),
):
    if with_replay and not (with_topic or with_rotation):
        view = replay_cache.read(date, slot, replay_code, with_overview=True)
        if view is not None:
            return JSONResponse(view, headers={"Cache-Control": "private, no-store"})
    cached = dashboard.read(date, slot, with_topic=with_topic, with_rotation=with_rotation)
    if cached is None and with_rotation and not with_topic:
        cached = replay_cache.read_rotation(date, slot)
    if cached is None and (with_topic or with_rotation):
        cached = dashboard.on_demand(date, slot, with_topic=with_topic, with_rotation=with_rotation)
    if cached is not None:
        return JSONResponse(cached, headers={"Cache-Control": "private, no-store"})
    return read(desk.overview, selected(date, slot))


@router.get("/recap")
def recap(date: str, slot: str = "close"):
    if slot != "close":
        raise HTTPException(422, "盘后总结只读取收盘时点")
    return read(brief.recap, selected(date, slot))


@router.get("/links")
def links(date: str, slot: str = "latest", code: str | None = Query(None, pattern=TOPIC)):
    return read(detail.links, selected(date, slot), code)


@router.get("/hand")
def hand(
    date: str,
    slot: str = "latest",
    code: str | None = Query(None, pattern=TOPIC),
    include_archive: bool = False,
):
    cached = dashboard.hand(date, slot, code, include_archive)
    if cached is not None:
        return JSONResponse(cached, headers={"Cache-Control": "private, no-store"})
    return read(detail.hand, selected(date, slot), code, include_archive=include_archive)


@router.get("/topic")
def topic(date: str, code: str = Query(pattern=TOPIC), slot: str = "latest"):
    cached = dashboard.board(date, slot, code)
    if cached is not None:
        return JSONResponse(cached, headers={"Cache-Control": "private, no-store"})
    return read(detail.detail, selected(date, slot), code)


@router.get("/chain")
def chain(date: str, code: str = Query(pattern=TOPIC), slot: str = "latest", broad: bool = True):
    return read(detail.chain, selected(date, slot), code, broad)


@router.get("/stock")
def stock(date: str, code: str = Query(pattern=r"^\d{6}\.(SH|SZ|BJ)$"), slot: str = "latest"):
    return read(detail.stock, selected(date, slot), code)


@router.get("/strength")
def strength_lines(
    date: str,
    codes: str = Query(min_length=9, max_length=39),
    slot: str = "latest",
    follow: bool = False,
):
    if follow and slot != "latest":
        raise HTTPException(422, "固定历史档位不能跟随盘中")
    try:
        ids = strength.symbols(codes)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return read(strength.compare, selected(date, slot, replay=True), ids, follow)


@router.get("/rotation")
def matrix(date: str, slot: str = "latest", scope: str = "concept", metric: str = "gain", span: int = 1):
    if scope not in rotation.SCOPES or metric not in rotation.METRICS or span not in rotation.PERIODS:
        raise HTTPException(422, "请选择可用的轮动口径")
    cached = dashboard.read(date, slot, scope, metric, span)
    if cached is not None:
        return JSONResponse(cached, headers={"Cache-Control": "private, no-store"})
    return read(rotation.matrix, selected(date, slot), scope, metric, span)


@router.get("/replay")
def replay(date: str, slot: str = "latest", code: str | None = Query(None, pattern=TOPIC)):
    tape = replay_cache.read(date, slot, code)
    if tape is not None:
        return JSONResponse(tape, headers={"Cache-Control": "private, no-store"})
    return read(desk.replay, selected(date, slot, replay=True), code)


@router.get("/cases")
def cases(date: str, code: str = Query(pattern=TOPIC), slot: str = "latest"):
    return read(desk.cases, selected(date, slot), code)


@router.get("/conditions")
def conditions(date: str, code: str = Query(pattern=TOPIC), slot: str = "latest"):
    return read(observations.observe, selected(date, slot, replay=True), code)


@router.get("/crowd")
def crowd(date: str, slot: str = "latest"):
    cached = dashboard.crowd(date, slot)
    if cached is not None:
        return JSONResponse(cached, headers={"Cache-Control": "private, no-store"})
    return read(trial.crowd, selected(date, slot))


@router.get("/verification")
def verification(date: str, slot: str = "latest", window: int = Query(1, ge=0, le=3)):
    return read(trial.measure, selected(date, slot), window)


@router.get("/symbols")
def symbols(date: str, q: str = Query(min_length=1, max_length=32), slot: str = "latest"):
    return read(detail.symbols, selected(date, slot), q)


@router.get("/tracking")
def tracking_log(date: str, code: str | None = Query(None, pattern=TOPIC), slot: str = "latest"):
    return read(tracking.ledger, selected(date, slot), code)


@router.get("/performance")
def performance(date: str, slot: str = "latest"):
    return read(trial.daily, selected(date, slot))


@router.get("/roles")
def roles_history(
    date: str,
    code: str = Query(pattern=TOPIC),
    slot: str = "latest",
    anchor: str | None = None,
    broad: bool = True,
):
    return read(roles.history, selected(date, slot), code, anchor, broad)
