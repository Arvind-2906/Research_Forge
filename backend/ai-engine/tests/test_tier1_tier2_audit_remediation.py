"""Regression Tests for Tier 1 & Safe Tier 2 Audit Remediations in AI Engine."""

import socket
from unittest.mock import AsyncMock, MagicMock, patch

import httpcore
import numpy as np
import pytest
from httpx import ASGITransport, AsyncClient

from agents.extraction.source_extraction_agent import direct_scrape_url
from agents.verification.gap_analysis_agent import scrub_external_search_query
from config.settings import Settings, get_settings
from database.repositories.claim_repository import ClaimRepository
from database.repositories.memory_repository import MemoryRepository
from database.repositories.source_repository import SourceRepository
from graph.nodes.discovery_nodes import web_research_node
from graph.nodes.extraction_nodes import source_extraction_node
from main import app
from mcp.manager import mcp_manager
from rag.pipelines.rag_pipeline import rag_pipeline
from rag.retrieval.vector_search import SearchRequest, VectorSearchService
from schemas.mcp import MCPToolDefinition
from services.execution_service import _format_safe_run_error


VALID_KEY = get_settings().INTERNAL_SERVICE_SECRET


# ---------------------------------------------------------------------------
# CRIT-01: Fail-Closed Tenant Scope in MemoryRepository
# ---------------------------------------------------------------------------

async def test_crit01_memory_repository_requires_tenant_and_filters_workspaces():
    repo = MemoryRepository()

    with pytest.raises(ValueError):
        await repo.search_memories([0.1] * 384)

    with pytest.raises(ValueError):
        await repo.list_memories()

    executed_queries = []

    class _FakeCursor:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def execute(self, sql, params):
            executed_queries.append((sql, params))

        async def fetchall(self):
            return []

    class _FakeConn:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def cursor(self, row_factory=None):
            return _FakeCursor()

    with patch("database.repositories.memory_repository.db.get_connection", return_value=_FakeConn()):
        await repo.search_memories([0.0] * 384, user_id="u_1", workspace_ids=["ws_a", "ws_b"])

    assert len(executed_queries) == 1
    sql, params = executed_queries[0]
    scalar_params = [p for p in params if not isinstance(p, np.ndarray)]
    assert 'm."userId" = %s' in sql
    assert "ANY(%s)" in sql
    assert "u_1" in scalar_params
    assert ["ws_a", "ws_b"] in scalar_params


# ---------------------------------------------------------------------------
# HIGH-01: Cross-Tenant Snapshot Rejection in ClaimRepository
# ---------------------------------------------------------------------------

async def test_high01_claim_repository_blocks_cross_tenant_snapshot_and_avoids_global_fallback():
    repo = ClaimRepository()
    queries = []

    class _FakeCursor:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def execute(self, sql, params=None):
            queries.append(sql)

        async def fetchone(self):
            return None

    class _FakeConn:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def cursor(self, row_factory=None):
            return _FakeCursor()

    # Reject explicit snapshot belonging to a different workspace/run
    with patch("database.repositories.claim_repository.db.get_connection", return_value=_FakeConn()):
        with pytest.raises(ValueError, match="does not belong"):
            await repo._resolve_scoped_snapshot_id(
                snapshot_id="snap_from_ws_b",
                run_id="run_ws_a",
                source_url="https://example.com/a",
                fallback_quote="quote",
            )
    assert len(queries) == 1
    assert 'rp."workspaceId"' in queries[0]


# ---------------------------------------------------------------------------
# MED-01: Fail-Closed MCPManager DB Lookup & user_id Graph Node Propagation
# ---------------------------------------------------------------------------

async def test_med01_mcp_manager_fails_closed_on_db_error_and_nodes_forward_user_id():
    read_tool = MCPToolDefinition(
        name="tavily_search",
        description="Search",
        input_schema={"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
        provider="tavily",
        read_only=True,
    )
    fake_client = MagicMock(is_connected=True)

    with patch.object(mcp_manager, "_initialized", True), \
         patch("mcp.manager.tool_registry.get_tool", return_value=read_tool), \
         patch("mcp.manager.tool_registry.get_client_for_tool", return_value=fake_client), \
         patch("mcp.manager.mcp_repository.resolve_workspace_context", new=AsyncMock(side_effect=RuntimeError("db down"))):
        resp = await mcp_manager.invoke_tool(
            tool_name="tavily_search",
            arguments={"query": "quantum"},
            run_id="run_1",
            user_id="user_1",
            workspace_id="ws_1",
        )
        assert resp.status == "FORBIDDEN"

    # Graph nodes forward user_id from ResearchState to agents
    fake_web_out = MagicMock(sources=[])
    fake_ext_out = MagicMock(extracted_sources=[])
    with patch("graph.nodes.discovery_nodes.web_research_agent.run", new=AsyncMock(return_value=fake_web_out)) as mock_web, \
         patch("graph.nodes.extraction_nodes.source_extraction_agent.run", new=AsyncMock(return_value=fake_ext_out)) as mock_ext:
        await web_research_node({"run_id": "r1", "workspace_id": "ws1", "user_id": "u_77", "search_queries": ["q"]})
        await source_extraction_node({
            "run_id": "r1",
            "workspace_id": "ws1",
            "user_id": "u_77",
            "discovered_sources": [{"url": "https://example.com"}],
            "extracted_sources": [],
        })
        assert mock_web.await_args.kwargs["user_id"] == "u_77"
        assert mock_ext.await_args.kwargs["user_id"] == "u_77"


# ---------------------------------------------------------------------------
# MED-02: RAG project_id Isolation & ingest_document run_id Ownership Check
# ---------------------------------------------------------------------------

async def test_med02_rag_project_filter_and_cross_workspace_run_rejection():
    svc = VectorSearchService()
    req = SearchRequest(query="test", workspace_id="ws_1", project_id="proj_A")

    with patch("rag.retrieval.vector_search.embedding_service.embed_query", new=AsyncMock(return_value=[0.1] * 384)), \
         patch("rag.retrieval.vector_search.source_repository.search_similar_chunks", new=AsyncMock(return_value=[])) as mock_repo:
        await svc.search(req)
        assert mock_repo.await_args.kwargs["project_id"] == "proj_A"

    # SourceRepository embeds project_id scoping in SQL
    repo = SourceRepository()
    sql_log = []

    class _FakeCursor:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def execute(self, sql, params=None):
            sql_log.append((sql, params))

        async def fetchall(self):
            return []

    class _FakeConn:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def cursor(self, row_factory=None):
            return _FakeCursor()

    with patch("database.repositories.source_repository.db.get_connection", return_value=_FakeConn()):
        await repo.search_similar_chunks([0.0] * 384, workspace_id="ws_1", project_id="proj_A")
    assert len(sql_log) == 1
    scalar_params = [p for p in sql_log[0][1] if not isinstance(p, np.ndarray)]
    assert "project_id" in sql_log[0][0]
    assert "proj_A" in scalar_params

    # ingest_document rejects cross-workspace run_id
    with patch("rag.pipelines.rag_pipeline.run_repository.get_run", new=AsyncMock(return_value={"id": "run_ws_b", "workspaceId": "ws_b"})):
        with pytest.raises(ValueError, match="does not belong"):
            await rag_pipeline.ingest_document(
                content=b"hello world",
                filename="doc.txt",
                workspace_id="ws_a",
                run_id="run_ws_b",
            )


# ---------------------------------------------------------------------------
# MED-03: DNS Rebinding Pinning in direct_scrape_url
# ---------------------------------------------------------------------------

async def test_med03_direct_scrape_pins_validated_ip_to_prevent_dns_rebinding():
    connect_hosts = []
    dns_calls = 0

    def fluctuating_getaddrinfo(host, port, *args, **kwargs):
        nonlocal dns_calls
        dns_calls += 1
        if dns_calls == 1:
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        # Simulate DNS rebinding returning loopback on any subsequent lookup!
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]

    body_bytes = b"<html><body>Hi</body></html>"
    raw_http = (
        f"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {len(body_bytes)}\r\nConnection: close\r\n\r\n".encode("ascii")
        + body_bytes
    )

    class _FakeStream(httpcore.AsyncNetworkStream):
        def __init__(self):
            self._buf = raw_http

        async def read(self, max_bytes, timeout=None):
            chunk, self._buf = self._buf[:max_bytes], self._buf[max_bytes:]
            return chunk

        async def write(self, buffer, timeout=None):
            return None

        async def aclose(self):
            return None

        async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            return self

    async def fake_connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        connect_hosts.append(host)
        return _FakeStream()

    with patch("utils.security.socket.getaddrinfo", side_effect=fluctuating_getaddrinfo), \
         patch("httpcore._backends.anyio.AnyIOBackend.connect_tcp", fake_connect_tcp):
        res = await direct_scrape_url("https://rebind.example.org/article")

    # Verify socket connected strictly to the pinned public IP from check #1, never 127.0.0.1
    assert connect_hosts == ["93.184.216.34"]
    assert "Hi" in res["content"]


# ---------------------------------------------------------------------------
# MED-04, LOW-01 & LOW-04: Safe Errors, Default Host/Tenant RL, Query Scrubbing
# ---------------------------------------------------------------------------

async def test_med04_low01_low04_error_sanitization_tenant_rl_and_query_scrubbing():
    safe_msg = _format_safe_run_error(RuntimeError("psycopg error postgresql://user:pw@db/prod"))
    assert "postgresql://" not in safe_msg
    assert "psycopg" not in safe_msg

    default_settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql://t:t@localhost:5432/t",
        INTERNAL_SERVICE_SECRET="x" * 32,
    )
    assert default_settings.HOST == "127.0.0.1"

    # Per-tenant rate limit bucket isolation via X-Workspace-Id
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with patch("api.routes.rag.rag_pipeline.ingest_document", new=AsyncMock(side_effect=ValueError("bad"))):
            h_ws1 = {
                "X-Internal-Service-Key": VALID_KEY,
                "X-Test-Rate-Limit": "true",
                "X-Test-Rate-Limit-Max": "1",
                "X-Workspace-Id": "ws_rl_tenant_1",
            }
            h_ws2 = {
                "X-Internal-Service-Key": VALID_KEY,
                "X-Test-Rate-Limit": "true",
                "X-Test-Rate-Limit-Max": "1",
                "X-Workspace-Id": "ws_rl_tenant_2",
            }
            r1 = await client.post("/api/v1/rag/ingest", headers=h_ws1, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws_rl_tenant_1"})
            r1_exceed = await client.post("/api/v1/rag/ingest", headers=h_ws1, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws_rl_tenant_1"})
            r2_other_tenant = await client.post("/api/v1/rag/ingest", headers=h_ws2, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws_rl_tenant_2"})

    assert r1.status_code == 400
    assert r1_exceed.status_code == 429
    assert r2_other_tenant.status_code == 400

    scrubbed = scrub_external_search_query("alice@corp.internal sk-secretkey12345678 benchmarks")
    assert "alice@corp.internal" not in scrubbed
    assert "sk-secretkey12345678" not in scrubbed
    assert "benchmarks" in scrubbed

    out = await web_research_node({
        "run_id": "r_doc_only",
        "workspace_id": "ws_1",
        "research_specification": {"external_search_enabled": False},
        "search_queries": ["confidential query"],
    })
    assert out["discovered_sources"] == []
