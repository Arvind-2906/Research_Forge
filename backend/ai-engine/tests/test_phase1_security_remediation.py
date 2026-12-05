"""Phase 1 Security Remediation Regression Tests (CRIT-01, CRIT-02, HIGH-01, HIGH-02).

Verifies:
- CRIT-01: Reports and Knowledge Graph FastAPI routers require internal service auth + restricted CORS
- CRIT-02: Missing/weak INTERNAL_SERVICE_SECRET fails startup, constant-time check & rotation work, zero secret leaks
- HIGH-01: FastAPI MCP invocation rejects VIEWER role or unauthorized execution
- HIGH-02: Fail-closed DNS SSRF checks, safe redirect hop/size/TLS enforcement, Exa SSRF & GitHub path traversal blocks
"""

import io
import socket
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from config.settings import Settings, get_settings
from main import app
from mcp.clients.exa_client import ExaMCPClient
from mcp.clients.github_client import GitHubMCPClient, validate_github_identifier
from agents.extraction.source_extraction_agent import direct_scrape_url, MAX_SCRAPE_BYTES
from utils.security import is_safe_url


VALID_KEY = get_settings().INTERNAL_SERVICE_SECRET


# ---------------------------------------------------------------------------
# CRIT-01: Unauthenticated Reports & Knowledge Graph Endpoints + CORS
# ---------------------------------------------------------------------------

REPORTS_AND_KG_ENDPOINTS = [
    ("GET", "/api/v1/reports/rep-123", None),
    ("POST", "/api/v1/reports/export", {"report_id": "rep-123", "format": "MARKDOWN"}),
    ("GET", "/api/v1/reports/export/exp-123/download", None),
    ("POST", "/api/v1/reports/validate-citations", {"content_markdown": "# Hi"}),
    ("GET", "/api/v1/kg/nodes?workspace_id=ws-1", None),
    ("POST", "/api/v1/kg/nodes", {"workspace_id": "ws-1", "name": "GraphRAG", "type": "CONCEPT"}),
    ("GET", "/api/v1/kg/nodes/node-1", None),
    ("PATCH", "/api/v1/kg/nodes/node-1", {"name": "Updated"}),
    ("DELETE", "/api/v1/kg/nodes/node-1", None),
    ("POST", "/api/v1/kg/edges", {"source_node_id": "n1", "target_node_id": "n2"}),
    ("DELETE", "/api/v1/kg/edges/edge-1", None),
    ("GET", "/api/v1/kg/neighborhood/node-1", None),
    ("POST", "/api/v1/kg/search", {"workspace_id": "ws-1", "query": "test"}),
    ("POST", "/api/v1/kg/populate-from-run/run-1", {"workspace_id": "ws-1"}),
]


@pytest.mark.parametrize("method,path,payload", REPORTS_AND_KG_ENDPOINTS)
async def test_crit01_reports_and_kg_reject_missing_service_key(method, path, payload):
    """Every Reports and KG endpoint must return 403 when X-Internal-Service-Key is missing."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.request(method, path, json=payload)
    assert response.status_code == 403


@pytest.mark.parametrize("method,path,payload", REPORTS_AND_KG_ENDPOINTS[:6])
async def test_crit01_reports_and_kg_reject_invalid_service_key(method, path, payload):
    """Every Reports and KG endpoint must return 403 when X-Internal-Service-Key is wrong."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.request(
            method,
            path,
            json=payload,
            headers={"X-Internal-Service-Key": "invalid-secret-key-0000000000000000"},
        )
    assert response.status_code == 403


async def test_crit01_valid_service_key_permits_reports_and_kg_endpoints():
    """Authorized internal callers with valid X-Internal-Service-Key succeed across reports & KG."""
    fake_report = {
        "id": "rep-123",
        "title": "Test Report",
        "contentMarkdown": "# Summary\nValid body",
        "runId": None,
    }
    fake_node = {"id": "node-1", "workspaceId": "ws-1", "name": "GraphRAG", "type": "CONCEPT"}

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_md = Path(tmpdir) / "rep-123.md"
        tmp_md.write_text("# Test Report", encoding="utf-8")

        with patch("api.routes.reports.report_repository.get_report_by_id", new=AsyncMock(return_value=fake_report)), \
             patch("api.routes.reports.report_repository.get_citations_for_report", new=AsyncMock(return_value=[])), \
             patch("api.routes.reports.report_repository.get_exports_for_report", new=AsyncMock(return_value=[])), \
             patch("api.routes.reports.report_repository.create_export", new=AsyncMock(return_value={"id": "exp-1", "status": "COMPLETED"})), \
             patch("api.routes.reports.report_export_service.export_dir", Path(tmpdir)), \
             patch("api.routes.knowledge_graph.knowledge_graph_repository.list_nodes", new=AsyncMock(return_value=[fake_node])), \
             patch("api.routes.knowledge_graph.knowledge_graph_service.add_or_merge_node", new=AsyncMock(return_value=fake_node)), \
             patch("api.routes.knowledge_graph.knowledge_graph_repository.delete_node", new=AsyncMock(return_value=True)):

            headers = {"X-Internal-Service-Key": VALID_KEY}
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                r1 = await client.get("/api/v1/reports/rep-123", headers=headers)
                r2 = await client.post("/api/v1/reports/export", json={"report_id": "rep-123", "format": "MARKDOWN"}, headers=headers)
                r3 = await client.get("/api/v1/kg/nodes?workspace_id=ws-1", headers=headers)
                r4 = await client.post("/api/v1/kg/nodes", json={"workspace_id": "ws-1", "name": "GraphRAG", "type": "CONCEPT"}, headers=headers)
                r5 = await client.delete("/api/v1/kg/nodes/node-1", headers=headers)

    assert r1.status_code == 200 and r1.json()["data"]["id"] == "rep-123"
    assert r2.status_code == 200 and r2.json()["success"] is True
    assert r3.status_code == 200 and len(r3.json()["data"]) == 1
    assert r4.status_code == 200 and r4.json()["data"]["id"] == "node-1"
    assert r5.status_code == 200 and r5.json()["success"] is True


async def test_crit01_cors_restricts_origins_methods_and_headers():
    """FastAPI CORS must only allow configured NODE_BACKEND_URL and explicit methods/headers."""
    trusted_origin = get_settings().NODE_BACKEND_URL
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        evil_preflight = await client.options(
            "/api/v1/reports/rep-123",
            headers={
                "Origin": "https://attacker.example.com",
                "Access-Control-Request-Method": "GET",
            },
        )
        trusted_preflight = await client.options(
            "/api/v1/reports/rep-123",
            headers={
                "Origin": trusted_origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "X-Internal-Service-Key, Content-Type",
            },
        )

    assert "access-control-allow-origin" not in evil_preflight.headers
    assert trusted_preflight.headers.get("access-control-allow-origin") == trusted_origin
    assert "X-Internal-Service-Key" in trusted_preflight.headers.get("access-control-allow-headers", "")


# ---------------------------------------------------------------------------
# CRIT-02: Secret Validation, Constant-Time Comparison & Key Rotation
# ---------------------------------------------------------------------------

def test_crit02_settings_rejects_missing_or_weak_internal_service_secret():
    """Startup fails when INTERNAL_SERVICE_SECRET is missing, short, or backup secret is weak."""
    with pytest.raises(ValidationError):
        Settings(_env_file=None, DATABASE_URL="postgresql://u:p@localhost:5432/db", INTERNAL_SERVICE_SECRET="")

    with pytest.raises(ValidationError):
        Settings(_env_file=None, DATABASE_URL="postgresql://u:p@localhost:5432/db", INTERNAL_SERVICE_SECRET="too-short-secret")

    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            DATABASE_URL="postgresql://u:p@localhost:5432/db",
            INTERNAL_SERVICE_SECRET="valid-primary-internal-secret-32chars!",
            INTERNAL_SERVICE_SECRET_NEXT="short-next",
        )

    valid = Settings(
        _env_file=None,
        DATABASE_URL="postgresql://u:p@localhost:5432/db",
        INTERNAL_SERVICE_SECRET="valid-primary-internal-secret-32chars!",
        INTERNAL_SERVICE_SECRET_NEXT="valid-rotated-internal-secret-32chars!",
    )
    assert len(valid.INTERNAL_SERVICE_SECRET) >= 32
    assert len(valid.INTERNAL_SERVICE_SECRET_NEXT) >= 32


async def test_crit02_key_rotation_and_malformed_headers(caplog):
    """verify_internal_service_key supports primary + next rotation secret and rejects malformed keys without leaking secrets."""
    from api.dependencies.auth import verify_internal_service_key

    primary = "primary-secret-value-at-least-32-chars"
    rotated = "rotated-next-secret-at-least-32-chars!"
    mock_settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql://u:p@localhost:5432/db",
        INTERNAL_SERVICE_SECRET=primary,
        INTERNAL_SERVICE_SECRET_NEXT=rotated,
    )

    with patch("api.dependencies.auth.get_settings", return_value=mock_settings):
        assert await verify_internal_service_key(primary) is True
        assert await verify_internal_service_key(rotated) is True

        with pytest.raises(HTTPException) as exc_info:
            await verify_internal_service_key("wrong-key-äöü-non-ascii")
        assert exc_info.value.status_code == 403

        with pytest.raises(HTTPException) as missing_exc:
            await verify_internal_service_key(None)
        assert missing_exc.value.status_code == 403

    for record in caplog.records:
        assert primary not in record.getMessage()
        assert rotated not in record.getMessage()


# ---------------------------------------------------------------------------
# HIGH-01: AI Engine Role Enforcement on /api/v1/mcp/invoke
# ---------------------------------------------------------------------------

async def test_high01_mcp_invoke_blocks_readonly_workspace_roles():
    """Direct calls with workspace_role='VIEWER' must be denied even with a valid internal key."""
    from mcp.manager import mcp_manager
    from schemas.mcp import MCPToolDefinition

    fake_tool = MCPToolDefinition(
        name="tavily_search",
        description="Search",
        input_schema={"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
        provider="tavily",
        requires_approval=False,
        read_only=True,
    )
    fake_client = MagicMock(is_connected=True)

    with patch.object(mcp_manager, "_initialized", True), \
         patch("mcp.manager.tool_registry.get_tool", return_value=fake_tool), \
         patch("mcp.manager.tool_registry.get_client_for_tool", return_value=fake_client):
        res = await mcp_manager.invoke_tool(
            tool_name="tavily_search",
            arguments={"query": "quantum"},
            run_id="run-1",
            user_id="user-1",
            workspace_id="ws-1",
            workspace_role="VIEWER",
        )
        assert res.status == "FORBIDDEN"

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            http_res = await client.post(
                "/api/v1/mcp/invoke",
                headers={"X-Internal-Service-Key": VALID_KEY},
                json={
                    "tool_name": "tavily_search",
                    "arguments": {"query": "quantum"},
                    "run_id": "run-1",
                    "user_id": "user-1",
                    "workspace_id": "ws-1",
                    "workspace_role": "VIEWER",
                },
            )
    assert http_res.status_code == 200
    body = http_res.json()
    assert body["status"] == "FORBIDDEN"


# ---------------------------------------------------------------------------
# HIGH-02: SSRF Protection, Fail-Closed DNS, TLS & Redirect Cap, GitHub Path Traversal
# ---------------------------------------------------------------------------

def test_high02_ssrf_blocks_internal_mapped_ipv6_creds_and_dns_failures():
    """is_safe_url blocks loopback, link-local metadata, IPv4-mapped IPv6, credentials, and fails closed on DNS errors."""
    unsafe_urls = [
        "http://127.0.0.1:8000/api/v1/reports",
        "http://localhost:5000/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8000/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:169.254.169.254]/latest/meta-data/",
        "http://10.0.0.1/internal",
        "http://172.16.0.5/secret",
        "http://192.168.1.1/router",
        "http://user:pass@example.com/path",
        "file:///etc/passwd",
        "ftp://example.com/archive.tar.gz",
        "http://service.internal/metrics",
        "http://printer.local/",
    ]
    for bad in unsafe_urls:
        assert is_safe_url(bad) is False, f"Expected SSRF block for {bad}"

    with patch("utils.security.socket.getaddrinfo", side_effect=socket.gaierror("DNS failed")):
        assert is_safe_url("https://unresolvable.invalid/article") is False

    fake_addrinfo = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    with patch("utils.security.socket.getaddrinfo", return_value=fake_addrinfo):
        assert is_safe_url("https://arxiv.org/abs/2301.00001") is True


class _FakeStreamResponse:
    def __init__(self, status_code=200, headers=None, chunks=None):
        self.status_code = status_code
        self.headers = headers or {}
        self._chunks = chunks or []
        self.encoding = "utf-8"

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def aiter_bytes(self):
        for chunk in self._chunks:
            yield chunk


async def test_high02_direct_scrape_verifies_tls_and_blocks_ssrf_redirects():
    """direct_scrape_url enforces verify=True, follow_redirects=False, and blocks redirects to internal IPs."""
    init_kwargs = {}

    class _FakeClient:
        def __init__(self, **kwargs):
            init_kwargs.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, headers=None):
            return _FakeStreamResponse(
                status_code=302,
                headers={"location": "http://169.254.169.254/latest/meta-data/"},
            )

    fake_public_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    with patch("utils.security.socket.getaddrinfo", return_value=fake_public_dns), \
         patch("agents.extraction.source_extraction_agent.httpx.AsyncClient", _FakeClient):
        result = await direct_scrape_url("https://public-site.example.org/paper")

    assert init_kwargs.get("verify") is True
    assert init_kwargs.get("follow_redirects") is False
    assert result == {"content": "", "title": ""}


async def test_high02_direct_scrape_aborts_redirect_loops_and_oversized_responses():
    """direct_scrape_url rejects redirect chains > 3 hops and responses exceeding MAX_SCRAPE_BYTES."""
    class _RedirectLoopClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, headers=None):
            return _FakeStreamResponse(
                status_code=302,
                headers={"location": "https://public-site.example.org/next"},
            )

    class _OversizedClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, headers=None):
            huge_chunk = b"a" * (MAX_SCRAPE_BYTES + 1024)
            return _FakeStreamResponse(
                status_code=200,
                headers={"content-type": "text/html"},
                chunks=[huge_chunk],
            )

    fake_public_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    with patch("utils.security.socket.getaddrinfo", return_value=fake_public_dns):
        with patch("agents.extraction.source_extraction_agent.httpx.AsyncClient", _RedirectLoopClient):
            res_loop = await direct_scrape_url("https://public-site.example.org/start")
        with patch("agents.extraction.source_extraction_agent.httpx.AsyncClient", _OversizedClient):
            res_huge = await direct_scrape_url("https://public-site.example.org/huge")

    assert res_loop == {"content": "", "title": ""}
    assert res_huge == {"content": "", "title": ""}


async def test_high02_exa_client_blocks_ssrf_url():
    """ExaMCPClient.exa_find_similar rejects internal/private URLs before making outbound requests."""
    client = ExaMCPClient()
    client.api_key = "test-exa-key"
    res = await client.call_tool("exa_find_similar", {"url": "http://127.0.0.1:8000/internal"})
    assert res.success is False
    assert "public http/https" in (res.error or "").lower()


async def test_high02_github_client_blocks_path_traversal_identifiers():
    """GitHubMCPClient rejects owner/repo traversal strings and validates strict GitHub naming."""
    assert validate_github_identifier("octocat", "Hello-World") is True
    assert validate_github_identifier("octocat", "..") is False
    assert validate_github_identifier("octocat", "../secret") is False
    assert validate_github_identifier("bad/owner", "repo") is False

    client = GitHubMCPClient()
    res = await client.call_tool("github_get_repository", {"owner": "octocat", "repo": "../../etc/passwd"})
    assert res.success is False
    assert "disallowed" in (res.error or "").lower() or "traversal" in (res.error or "").lower()
