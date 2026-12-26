"""Restrictions for a public API instance. A private worker keeps its own grants."""
import os
import posixpath
import re

from fastapi.responses import HTMLResponse


def hosted_site() -> bool:
    mode = os.environ.get("SHIXU_HOSTED", "0")
    if mode not in ("0", "1"):
        raise RuntimeError("SHIXU_HOSTED 仅支持 0 或 1")
    return mode == "1"


# The proxy is a second boundary. Enforce the same policy before FastAPI
# dispatch, including requests arriving directly at the hosted API.
_ADMIN_WRITES = re.compile(
    r"/api/v1/(?:sync|settings/automatic-tasks"
    r"|market/(?:auction|intraday|noon|dragon-tiger|sector-chart|stock-tape|company-evidence|abnormal)/jobs"
    r"|market/(?:auction|intraday)/automation"
    r"|market/stock-tape/(?:prepare|settings|today|session|cache)"
    r"|data/quote-gap-source|research/jobs"
    r"|intraday-monitor/settings|core-observation/(?:sampling|auction/settings|manual-settings)"
    r"|tasks/[^/]+/(?:pause|resume|cancel|retry))(?:/|$)"
)
_SOURCE_ASSET = re.compile(
    r"/assets/(?:Sources|DeskSources|DeskProviders|AIProviderSettings|StockPopularity)-[\w-]+\.(?:js|css)$"
)


def restricted(method: str, path: str) -> bool:
    # ASGI scope.path is already percent-decoded.
    path = posixpath.normpath("/" + path.lstrip("/"))
    if path == "/api/v1/market/stock-popularity" or path.startswith("/api/v1/market/stock-popularity/"):
        return True
    if path == "/api/v1/market/fuyao-review" or path.startswith("/api/v1/market/fuyao-review/"):
        return True
    if path.rstrip("/") in ("/api/v1/market/stock-tape/prepare", "/api/v1/market/stock-tape/settings",
                            "/api/v1/market/stock-tape/today", "/api/v1/market/stock-tape/session",
                            "/api/v1/market/stock-tape/studies",
                            "/api/v1/market/stock-tape/recent-notices",
                            "/api/v1/market/stock-tape/cache"):
        return True
    if _SOURCE_ASSET.fullmatch(path) or path == "/api/v1/sources" or path.startswith("/api/v1/sources/"):
        return True
    if path == "/api/v1/sync/session/daily-preview":
        return True
    read = method in ("GET", "HEAD")
    if path == "/api/v1/ai/providers" or path.startswith("/api/v1/ai/providers/"):
        return not (read and path == "/api/v1/ai/providers")
    return not read and bool(_ADMIN_WRITES.match(path))


def public_index(index) -> HTMLResponse:
    # The same image serves both modes. Set the capability before any JS runs.
    text = index.read_text(encoding="utf-8")
    return HTMLResponse(text.replace("<html", '<html data-hosted="1"', 1),
                        headers={"Cache-Control": "no-store"})
