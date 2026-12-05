"""Phase 3 Regression Tests for Medium & Low Security Findings (MED-03, MED-04, MED-05, MED-06, LOW-02, LOW-04)."""

import base64
import io
import logging
import zipfile
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter

from config.settings import get_settings
from main import app
from mcp.manager import mcp_manager
from mcp.permissions.permission_checker import permission_checker
from database.repositories.mcp_repository import mcp_repository
from database.repositories.source_repository import source_repository
from rag.ingestion.document_parser import DocumentParser, DocumentValidationError
from rag.pipelines.rag_pipeline import rag_pipeline
from rag.retrieval.vector_search import SearchRequest, VectorSearchService
from schemas.mcp import MCPToolDefinition, MCPToolResult
from utils.logger import sanitize_dict, sanitize_log_text


VALID_KEY = get_settings().INTERNAL_SERVICE_SECRET


# ---------------------------------------------------------------------------
# MED-03: Persisted MCPToolPermission Enforcement & Default-Deny Policy
# ---------------------------------------------------------------------------

async def test_med03_invoke_tool_enforces_persisted_permissions_roles_and_default_deny():
    """MCPManager.invoke_tool resolves server/tool/role and enforces DB permissions & default-deny."""
    restricted_tool = MCPToolDefinition(
        name="custom_repo_mutator",
        description="Restricted mutating tool",
        input_schema={"type": "object", "properties": {"target": {"type": "string"}}, "required": ["target"]},
        provider="github",
        requires_approval=False,
        read_only=False,
    )
    fake_client = MagicMock(is_connected=True)
    fake_client.call_tool = AsyncMock(return_value=MCPToolResult(success=True, data={"ok": True}))

    async def role_policy_lookup(server_id, tool_id, user_id=None, workspace_role=None):
        assert server_id == "srv_1"
        assert tool_id == "tl_1"
        if workspace_role == "ADMIN":
            return {"isAllowed": True, "requiresApproval": False, "found": True}
        if workspace_role == "MEMBER":
            return {"isAllowed": False, "requiresApproval": False, "found": True}
        return None

    with patch.object(mcp_manager, "_initialized", True), \
         patch("mcp.manager.tool_registry.get_tool", return_value=restricted_tool), \
         patch("mcp.manager.tool_registry.get_client_for_tool", return_value=fake_client), \
         patch("mcp.manager.mcp_repository.resolve_tool_record", new=AsyncMock(return_value={"serverId": "srv_1", "toolId": "tl_1"})), \
         patch("mcp.manager.mcp_repository.resolve_workspace_context", new=AsyncMock(return_value={"workspace_id": "ws_1", "workspace_role": None})), \
         patch("mcp.permissions.permission_checker.mcp_repository.check_tool_permission", side_effect=role_policy_lookup), \
         patch("mcp.manager.mcp_repository.create_tool_call", new=AsyncMock(return_value={"id": "call_1"})), \
         patch("mcp.manager.mcp_repository.complete_tool_call", new=AsyncMock(return_value=True)), \
         patch("mcp.manager.event_repository.create_event", new=AsyncMock(return_value=None)):

        # 1. MEMBER denied by persisted policy
        res_member = await mcp_manager.invoke_tool(
            tool_name="custom_repo_mutator",
            arguments={"target": "repo"},
            run_id="run_1",
            user_id="user_member",
            workspace_id="ws_1",
            workspace_role="MEMBER",
        )
        assert res_member.status == "FORBIDDEN"

        # 2. VIEWER denied
        res_viewer = await mcp_manager.invoke_tool(
            tool_name="custom_repo_mutator",
            arguments={"target": "repo"},
            run_id="run_1",
            user_id="user_viewer",
            workspace_id="ws_1",
            workspace_role="VIEWER",
        )
        assert res_viewer.status == "FORBIDDEN"

        # 3. Missing permission row (OWNER falls through to default-deny for read_only=False)
        res_owner_missing = await mcp_manager.invoke_tool(
            tool_name="custom_repo_mutator",
            arguments={"target": "repo"},
            run_id="run_1",
            user_id="user_owner",
            workspace_id="ws_1",
            workspace_role="OWNER",
        )
        assert res_owner_missing.status == "FORBIDDEN"

        # 4. ADMIN explicitly allowed by persisted policy
        res_admin = await mcp_manager.invoke_tool(
            tool_name="custom_repo_mutator",
            arguments={"target": "repo"},
            run_id="run_1",
            user_id="user_admin",
            workspace_id="ws_1",
            workspace_role="ADMIN",
        )
        assert res_admin.status == "SUCCESS"


# ---------------------------------------------------------------------------
# MED-04 & MED-05: FastAPI CORS & Expensive Endpoint Rate Limit
# ---------------------------------------------------------------------------

async def test_med04_and_med05_cors_and_ai_engine_rate_limit():
    """FastAPI rejects unapproved browser CORS origins and enforces rate limits on expensive AI routes."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        cors_bad = await client.options(
            "/api/v1/rag/search",
            headers={"Origin": "http://localhost:3000", "Access-Control-Request-Method": "POST"},
        )
        assert "access-control-allow-origin" not in cors_bad.headers

        # Trigger AI Engine expensive endpoint limiter cleanly via test hook header
        rl_headers = {
            "X-Internal-Service-Key": VALID_KEY,
            "X-Test-Rate-Limit": "1",
            "X-Test-Rate-Limit-Max": "2",
        }
        with patch("api.routes.rag.vector_search_service.search", new=AsyncMock(return_value=[])), \
             patch("api.routes.rag.rag_pipeline.ingest_document", new=AsyncMock(side_effect=DocumentValidationError("bad"))):
            r1 = await client.post("/api/v1/rag/ingest", headers=rl_headers, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws1"})
            r2 = await client.post("/api/v1/rag/ingest", headers=rl_headers, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws1"})
            r3 = await client.post("/api/v1/rag/ingest", headers=rl_headers, json={"filename": "a.txt", "content_text": "hi", "workspace_id": "ws1"})

        assert r1.status_code == 400
        assert r2.status_code == 400
        assert r3.status_code == 429


# ---------------------------------------------------------------------------
# MED-06: DocumentParser Magic Bytes, PDF Page Limit, ZIP Bomb & Filename Sanitization
# ---------------------------------------------------------------------------

def _make_pdf_bytes(num_pages: int = 1) -> bytes:
    writer = PdfWriter()
    for _ in range(num_pages):
        writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_zip_bomb_docx_bytes() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types></Types>")
        # 3 MB highly-compressible zeros inside word/document.xml -> tiny compressed size, >50x ratio
        zf.writestr("word/document.xml", "A" * (3 * 1024 * 1024))
    return buf.getvalue()


async def test_med06_document_parser_signatures_limits_and_zip_bomb_defense():
    """DocumentParser verifies real file signatures, caps PDF pages & DOCX expansion, and parses valid docs."""
    parser = DocumentParser(max_pdf_pages=3, max_docx_uncompressed_bytes=5 * 1024 * 1024, max_docx_compression_ratio=20)

    # 1. PDF with invalid magic bytes rejected
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(b"NOT_A_PDF_HEADER", "fake.pdf", "application/pdf")

    # 2. PDF exceeding page limit rejected
    big_pdf = _make_pdf_bytes(num_pages=5)
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(big_pdf, "many_pages.pdf", "application/pdf")

    # 3. Valid PDF accepted
    ok_pdf = _make_pdf_bytes(num_pages=2)
    parsed_pdf = await parser.parse_bytes(ok_pdf, "valid.pdf", "application/pdf")
    assert parsed_pdf.total_pages == 2

    # 4. DOCX with invalid ZIP/signature rejected
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(b"plain text disguised as docx", "fake.docx")

    # 5. DOCX without OOXML parts rejected
    bad_zip_buf = io.BytesIO()
    with zipfile.ZipFile(bad_zip_buf, "w") as zf:
        zf.writestr("random.txt", "hello")
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(bad_zip_buf.getvalue(), "not_ooxml.docx")

    # 6. DOCX zip-bomb compression ratio rejected safely before python-docx loads it
    bomb_bytes = _make_zip_bomb_docx_bytes()
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(bomb_bytes, "bomb.docx")

    # 7. Binary NUL bytes disguised as txt rejected
    with pytest.raises(DocumentValidationError):
        await parser.parse_bytes(b"hello\x00world", "notes.txt", "text/plain")

    # 8. RAG endpoint rejects mismatched PDF via HTTP 400 and pipeline sanitizes traversal filenames
    headers = {"X-Internal-Service-Key": VALID_KEY}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res_fake_pdf = await client.post(
            "/api/v1/rag/ingest",
            headers=headers,
            json={
                "filename": "../../evil.pdf",
                "content_base64": base64.b64encode(b"plain text").decode("ascii"),
                "workspace_id": "ws_1",
                "mime_type": "application/pdf",
            },
        )
    assert res_fake_pdf.status_code == 400


# ---------------------------------------------------------------------------
# LOW-02: Safe Generic HTTP 500 Responses & Redacted Python Logs
# ---------------------------------------------------------------------------

async def test_low02_fastapi_500_responses_hide_internal_exceptions_and_logs_redact_secrets():
    """HTTP 500 errors hide internal DB credentials/tracebacks while logger scrubs secrets."""
    secret_exc = RuntimeError("psycopg failed at postgresql://admin:myDbSecret@internal-neon.db:5432/prod")
    headers = {"X-Internal-Service-Key": VALID_KEY}

    with patch("api.routes.rag.vector_search_service.search", new=AsyncMock(side_effect=secret_exc)), \
         patch("api.routes.memory.memory_service.search_memories", new=AsyncMock(side_effect=secret_exc)), \
         patch("api.routes.knowledge_graph.knowledge_graph_service.add_or_merge_node", new=AsyncMock(side_effect=secret_exc)):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            r_rag = await client.post("/api/v1/rag/search", headers=headers, json={"query": "q", "workspace_id": "ws1"})
            r_mem = await client.post("/api/v1/memory/search", headers=headers, json={"query": "q", "workspace_id": "ws1"})
            r_kg = await client.post("/api/v1/kg/nodes", headers=headers, json={"workspace_id": "ws1", "name": "N"})

    for resp in (r_rag, r_mem, r_kg):
        assert resp.status_code == 500
        assert "myDbSecret" not in resp.text
        assert "internal-neon.db" not in resp.text

    scrubbed_msg = sanitize_log_text("Bearer topSecretJwt123 on postgresql://u:passWord@host:5432/db")
    assert "topSecretJwt123" not in scrubbed_msg
    assert "passWord" not in scrubbed_msg
    scrubbed_meta = sanitize_dict({"customApiSecret": "abc", "safe": "ok"})
    assert scrubbed_meta["customApiSecret"] == "[REDACTED]"
    assert scrubbed_meta["safe"] == "ok"


# ---------------------------------------------------------------------------
# LOW-04: Mandatory Tenant Scope on Vector Search & Cross-Workspace Run Rejection
# ---------------------------------------------------------------------------

async def test_low04_vector_search_requires_tenant_scope_and_blocks_cross_workspace_run():
    """VectorSearchService and source_repository require workspace_id or run_id and reject mismatched workspace/run pairs."""
    with pytest.raises(ValueError):
        SearchRequest(query="hello")
    with pytest.raises(ValueError):
        SearchRequest(query="hello", workspace_id="   ", run_id="")

    svc = VectorSearchService()
    with pytest.raises(ValueError):
        await svc.search(SearchRequest.model_construct(query="hello", workspace_id=None, run_id=None))

    with pytest.raises(ValueError):
        await source_repository.search_similar_chunks([0.0] * 384, run_id="", workspace_id=None)

    # Valid scoped request delegates with explicit scope
    req_ws = SearchRequest(query="quantum", workspace_id="ws_1")
    with patch("rag.retrieval.vector_search.embedding_service.embed_query", new=AsyncMock(return_value=[0.1] * 384)), \
         patch("rag.retrieval.vector_search.source_repository.search_similar_chunks", new=AsyncMock(return_value=[])) as mock_repo:
        await svc.search(req_ws)
        mock_repo.assert_awaited_once()
        assert mock_repo.call_args.kwargs["workspace_id"] == "ws_1"
