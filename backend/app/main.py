"""Application assembly; imports never launch data synchronization or workers."""
from contextlib import asynccontextmanager
import asyncio
from urllib.parse import urlparse
from fastapi import FastAPI,Request
from fastapi.responses import FileResponse,JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from app.core import APP_NAME,APP_ID,APP_VERSION,PROJECT_ROOT,ensure_ready
from app.routers import platform,workspace,backtests,watchlist,chart_annotations,market_mainlines,market_sentiment_snapshots,dragon_tiger,noon,auction,automatic_tasks
from app.routers import intraday, news_events, zodiac, fuyao_review, stock_popularity
from app.routers import ai
from app.routers import ai_events
from app.routers import company_evidence
from app.routers import automatic_price_alerts, intraday_monitor, core_observation
from app.services.supplement_access import SupplementWriteMiddleware
from app.services.increment_access import IncrementWorkbenchMiddleware
from app.services.ai_attachments import AIRequestSizeMiddleware
from app.services.ai_credential_cleanup import maintain_revisions
from app.startup_warmup import warmup_read_dependencies
from app.hosted import hosted_site, public_index, restricted

@asynccontextmanager
async def lifespan(app):
    ensure_ready()
    warmup_read_dependencies()
    stopping = asyncio.Event()
    cleanup = asyncio.create_task(maintain_revisions(stopping))
    try:
        yield
    finally:
        stopping.set()
        await cleanup

app=FastAPI(title=f'{APP_NAME} · A股研究工作台',version=APP_VERSION,lifespan=lifespan)
app.state.hosted = hosted_site()
app.add_middleware(GZipMiddleware,minimum_size=1024,compresslevel=4)
app.add_middleware(SupplementWriteMiddleware)
app.add_middleware(IncrementWorkbenchMiddleware)
app.add_middleware(AIRequestSizeMiddleware)
# Register the literal path before platform's /market/{kind} catch-all.
app.include_router(market_mainlines.router)
app.include_router(market_sentiment_snapshots.router)
app.include_router(dragon_tiger.router)
app.include_router(noon.router)
app.include_router(intraday.router)
app.include_router(news_events.router)
app.include_router(fuyao_review.router)
app.include_router(stock_popularity.router)
app.include_router(auction.router)
app.include_router(automatic_tasks.router)
app.include_router(ai.router)
app.include_router(ai_events.router)
app.include_router(company_evidence.router)
app.include_router(platform.router)
app.include_router(workspace.router)
app.include_router(backtests.router)
app.include_router(watchlist.router)
app.include_router(zodiac.router)
app.include_router(chart_annotations.router)
app.include_router(automatic_price_alerts.router)
app.include_router(intraday_monitor.router)
app.include_router(core_observation.router)

@app.get('/health',include_in_schema=False)
def health():return {'status':'ok','application':APP_ID,'app_name':APP_NAME,'version':APP_VERSION}

@app.middleware('http')
async def local_write_origin(request:Request,call_next):
    if request.app.state.hosted and restricted(request.method, request.scope['path']):
        return JSONResponse({'detail':'公开站点不开放数据源管理和采集操作'},403)
    origin=request.headers.get('origin')
    if origin and request.method not in ('GET','HEAD','OPTIONS'):
        parsed=urlparse(origin)
        if parsed.netloc!=request.headers.get('host') and parsed.hostname not in ('localhost','127.0.0.1','::1'):
            return JSONResponse({'detail':'跨站写请求被拒绝'},403)
    return await call_next(request)

@app.exception_handler(ValueError)
async def invalid_request(request:Request,error:ValueError):
    return JSONResponse({'detail':str(error)},422)

@app.exception_handler(RequestValidationError)
async def invalid_payload(request:Request,error:RequestValidationError):
    return JSONResponse({'detail':[{'loc':e.get('loc'),'msg':e.get('msg')} for e in error.errors()]},422)

dist=PROJECT_ROOT/'frontend/dist'
if (dist/'assets').is_dir():app.mount('/assets',StaticFiles(directory=dist/'assets'),name='assets')

@app.get('/{path:path}',include_in_schema=False)
def frontend(path:str,request:Request):
    if path.startswith('api/'):
        return JSONResponse({'detail':'接口不存在'},404)
    candidate=(dist/path).resolve()
    index=dist/'index.html'
    if candidate.is_relative_to(dist.resolve()) and candidate.is_file() and candidate!=index.resolve():
        return FileResponse(candidate)
    if index.is_file():
        return public_index(index) if request.app.state.hosted else FileResponse(index, headers={'Cache-Control':'no-cache'})
    return JSONResponse({'detail':'前端尚未构建，请在frontend执行npm ci && npm run build'},503)
