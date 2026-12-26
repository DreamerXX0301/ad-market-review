"""Public deployment policy, tested without a worker or external requests."""
import pytest
from fastapi.testclient import TestClient

from app import main
from app.hosted import hosted_site, restricted
from test_platform import isolated


def test_explicit_hosted_mode(monkeypatch):
    monkeypatch.delenv("SHIXU_HOSTED", raising=False)
    assert not hosted_site()
    monkeypatch.setenv("SHIXU_HOSTED", "1")
    assert hosted_site()
    monkeypatch.setenv("SHIXU_HOSTED", "disabled")
    with pytest.raises(RuntimeError):
        hosted_site()


@pytest.mark.parametrize("method,path", [
    ("GET", "/api/v1/sources"),
    ("HEAD", "/api/v1/%73ources"),
    ("GET", "/api/v1//sources/?tab=ai"),
    ("POST", "/api/v1/sources%2Ffuyao%2Fverify"),
    ("POST", "/api/v1/sources/fuyao/configure"),
    ("PUT", "/api/v1/ai/providers/openai"),
    ("POST", "/api/v1/ai/providers/openai/verify"),
    ("DELETE", "/api/v1/ai/providers/openai/credential"),
    ("POST", "/api/v1/sync/tasks"),
    ("POST", "/api/v1/sync/session/acknowledge"),
    ("POST", "/api/v1/sync/session/control"),
    ("GET", "/api/v1/sync/session/daily-preview"),
    ("HEAD", "/api/v1/sync/session/daily-preview/"),
    ("POST", "/api/v1/sync/sector-charts"),
    ("POST", "/api/v1/sync/topics"),
    ("POST", "/api/v1/sync/market-supplement"),
    ("POST", "/api/v1/research/jobs"),
    ("POST", "/api/v1/data/quote-gap-source"),
    ("PUT", "/api/v1/settings/automatic-tasks"),
    ("PUT", "/api/v1/market/intraday/automation"),
    ("POST", "/api/v1/market/auction/automation"),
    ("PUT", "/api/v1/core-observation/auction/settings"),
    ("PUT", "/api/v1/core-observation/manual-settings"),
    ("PUT", "/api/v1/core-observation/sampling/settings"),
    ("POST", "/api/v1/core-observation/sampling/prepare"),
    ("PUT", "/api/v1/intraday-monitor/settings"),
    ("GET", "/api/v1/market/stock-tape/prepare"),
    ("POST", "/api/v1/market/stock-tape/prepare"),
    ("POST", "/api/v1/market/stock-tape/settings"),
    ("GET", "/api/v1/market/stock-tape/today"),
    ("POST", "/api/v1/market/stock-tape/today"),
    *((method, f"/api/v1/market/stock-tape/{name}") for name in ("session", "cache", "studies") for method in ("GET", "POST")),
    *(("POST", f"/api/v1/market/{kind}/jobs") for kind in
      ("noon", "auction", "intraday", "dragon-tiger", "sector-chart", "stock-tape")),
    *(("POST", f"/api/v1/tasks/demo/{action}") for action in ("retry", "resume", "pause", "cancel")),
    *(("GET", f"/assets/{name}-Ab-0_X.{ext}") for name in
      ("Sources", "DeskSources", "DeskProviders", "AIProviderSettings", "StockPopularity") for ext in ("js", "css")),
])
def test_public_denies_before_dispatch(monkeypatch, method, path):
    monkeypatch.setattr(main.app.state, "hosted", True)
    response = TestClient(main.app).request(method, path, headers={"Origin": "http://testserver"})
    assert response.status_code == 403


def test_policy_keeps_related_features():
    for path in ("ai/providers", "research/jobs", "market/noon", "market/sector-chart",
                 "bootstrap", "data/status", "tasks/job", "market/intraday/automation",
                 "core-observation/manual-settings", "sync/session"):
        assert not restricted("GET", "/api/v1/" + path)
    for path in ("ai/sessions", "ai/tasks/demo/cancel", "ai/sessions/id/messages",
                 "strategies/id/runs", "market/noon/id/notes", "core-observation/alerts/read"):
        assert not restricted("POST", "/api/v1/" + path)
    assert not restricted("GET", "/assets/index-ui123.js")
    assert not restricted("GET", "/author-wechat.jpg")


def test_contact_and_local_mode_are_independent(isolated, monkeypatch):
    dist = isolated / "dist"
    dist.mkdir()
    (dist / "index.html").write_text('<!doctype html><html lang="zh-CN"></html>')
    (dist / "author-wechat.jpg").write_bytes(b"test-only-image")
    monkeypatch.setattr(main, "dist", dist)
    client = TestClient(main.app)
    for public in (True, False):
        monkeypatch.setattr(main.app.state, "hosted", public)
        for path in ["/", "/index.html", "/history"]:
            response = client.get(path)
            assert ('data-hosted="1"' in response.text) is public
            assert response.headers["Cache-Control"] == ("no-store" if public else "no-cache")
        assert client.get("/author-wechat.jpg").content == b"test-only-image"
        assert client.get("/api/v1/sources").status_code == (403 if public else 200)
        assert client.get("/api/v1/ai/providers").status_code == 200
        assert client.get("/api/v1/bootstrap?scope=navigation").status_code == 200


@pytest.mark.parametrize("scope,view", [("full", "full"), ("navigation", "workbench")])
def test_public_overviews_do_not_read_account_probes(isolated, monkeypatch, scope, view):
    from app.services import source_service

    client = TestClient(main.app)
    bootstrap = f"/api/v1/bootstrap?scope={scope}"
    status = f"/api/v1/data/status?view={view}"
    monkeypatch.setattr(main.app.state, "hosted", False)
    assert client.get(bootstrap).json()["sources"]
    local = client.get(status).json()
    assert "configured" in local["sync_configuration"]

    def reject_account_read(**kwargs):
        pytest.fail("公开概览不能读取账号能力核验记录")

    monkeypatch.setattr(source_service, "list_sources", reject_account_read)
    monkeypatch.setattr(main.app.state, "hosted", True)
    assert client.get(bootstrap).json()["sources"] == []
    public = client.get(status).json()
    assert public["sync_configuration"] == {"ready": False, "reason": "公开站点不提供手动同步"}
    assert public["public_supplement"] == local["public_supplement"]
    assert public["datasets"] == local["datasets"]
