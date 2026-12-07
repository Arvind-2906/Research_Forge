"""Regression Tests for Kroki Public API MCP Client, Diagram Generation Agent & Report Exports."""

import base64
import io
from unittest.mock import AsyncMock, MagicMock, patch

from PIL import Image as PILImage

from agents.reporting.diagram_agent import (
    DiagramPlanOutput,
    DiagramRepairOutput,
    PlannedDiagram,
    diagram_generation_agent,
    strip_diagram_fences,
)
from agents.reporting.report_generation_agent import report_generation_agent
from mcp.clients.kroki_client import KrokiMCPClient
from mcp.manager import mcp_manager
from mcp.routing.router import mcp_router
from schemas.mcp import MCPCallResponse
from services.report_export_service import ReportExportService


def _make_sample_png_bytes() -> bytes:
    buf = io.BytesIO()
    PILImage.new("RGB", (64, 48), color=(0, 105, 114)).save(buf, format="PNG")
    return buf.getvalue()


async def test_kroki_mcp_client_validation_ssrf_and_png_encoding():
    sample_png = _make_sample_png_bytes()
    client = KrokiMCPClient(endpoint="https://kroki.io")
    assert await client.connect() is True
    tools = await client.list_tools()
    assert [t.name for t in tools] == ["kroki_render_diagram"]
    assert tools[0].read_only is True

    # Reject unsupported diagram types and missing source
    bad_type = await client.call_tool("kroki_render_diagram", {"diagram_type": "invalid", "diagram_source": "A-->B"})
    assert bad_type.success is False
    empty_src = await client.call_tool("kroki_render_diagram", {"diagram_source": "   "})
    assert empty_src.success is False

    # Reject SSRF/loopback endpoint overrides
    unsafe_client = KrokiMCPClient(endpoint="http://127.0.0.1:8000")
    ssrf_res = await unsafe_client.call_tool("kroki_render_diagram", {"diagram_source": "flowchart LR\nA-->B"})
    assert ssrf_res.success is False
    assert "unsafe" in ssrf_res.error.lower()

    # Reject non-PNG bogus payload when png requested
    fake_bad_resp = MagicMock(status_code=200, content=b"not-a-png", text="not-a-png")
    fake_http_bad = AsyncMock()
    fake_http_bad.__aenter__.return_value.post = AsyncMock(return_value=fake_bad_resp)
    with patch("mcp.clients.kroki_client.is_safe_url", return_value=True), \
         patch("mcp.clients.kroki_client.httpx.AsyncClient", return_value=fake_http_bad):
        bad_png_res = await client.call_tool("kroki_render_diagram", {"diagram_source": "flowchart LR\nA-->B"})
        assert bad_png_res.success is False

    # Successful PNG render returns base64 data URI
    fake_ok_resp = MagicMock(status_code=200, content=sample_png, text="")
    fake_http_ok = AsyncMock()
    fake_http_ok.__aenter__.return_value.post = AsyncMock(return_value=fake_ok_resp)
    with patch("mcp.clients.kroki_client.is_safe_url", return_value=True), \
         patch("mcp.clients.kroki_client.httpx.AsyncClient", return_value=fake_http_ok):
        ok_res = await client.call_tool("kroki_render_diagram", {"diagram_source": "flowchart LR\nAPI-->Etcd"})
    assert ok_res.success is True
    assert ok_res.data["mime_type"] == "image/png"
    assert ok_res.data["data_uri"].startswith("data:image/png;base64,")


async def test_kroki_registered_in_mcp_manager_and_router():
    await mcp_manager.initialize()
    tool = mcp_router.resolve_tool_for_capability("generate_diagram")
    assert tool is not None
    assert tool.name == "kroki_render_diagram"


async def test_diagram_agent_plans_repairs_and_embeds_into_report_and_exports(tmp_path):
    assert strip_diagram_fences("```mermaid\nflowchart LR\nA-->B\n```") == "flowchart LR\nA-->B"

    sample_png = _make_sample_png_bytes()
    data_uri = f"data:image/png;base64,{base64.b64encode(sample_png).decode('ascii')}"

    plan = DiagramPlanOutput(
        should_include=True,
        diagrams=[
            PlannedDiagram(
                title="Kubernetes Control Plane Architecture",
                caption="Interaction between kube-apiserver, etcd, scheduler, and kubelet.",
                diagram_type="mermaid",
                diagram_source="flowchart TB\nAPI(kube-apiserver)-->Etcd[(etcd)]",
            )
        ],
    )
    repair = DiagramRepairOutput(diagram_source='flowchart TB\nAPI["kube-apiserver"]-->Etcd["etcd"]')

    with patch("agents.reporting.diagram_agent.llm_service.ainvoke_structured", new=AsyncMock(side_effect=[
        MagicMock(parsed=plan),
        MagicMock(parsed=repair),
    ])), \
         patch.object(mcp_manager, "_initialized", True), \
         patch("agents.reporting.diagram_agent.mcp_manager.invoke_tool", new=AsyncMock(side_effect=[
             MCPCallResponse(call_id="c1", status="FAILED", error="Kroki render failed (HTTP 400): syntax error"),
             MCPCallResponse(call_id="c2", status="SUCCESS", result={"data": {"data_uri": data_uri}}),
         ])) as mock_invoke, \
         patch("agents.reporting.diagram_agent.event_repository.create_event", new=AsyncMock(return_value=None)):
        rendered = await diagram_generation_agent.run(
            run_id="run_k8s_1",
            research_query="Kubernetes Architecture",
            synthesis={"executive_summary": "K8s orchestrates containers.", "sections": [{"title": "Control Plane", "content": "kube-apiserver + etcd"}]},
            workspace_id="ws_1",
            user_id="u_1",
        )

    assert len(rendered) == 1
    assert rendered[0]["data_uri"] == data_uri
    assert mock_invoke.await_count == 2
    assert mock_invoke.await_args_list[0].kwargs["workspace_id"] == "ws_1"
    assert mock_invoke.await_args_list[0].kwargs["user_id"] == "u_1"

    # Assemble report + export to HTML, DOCX, PDF cleanly
    with patch("agents.reporting.report_generation_agent.report_repository.create_or_update_report", new=AsyncMock(return_value={"id": "rep_k8s"})), \
         patch("agents.reporting.report_generation_agent.report_repository.create_citations", new=AsyncMock(return_value=None)), \
         patch("agents.reporting.report_generation_agent.event_repository.create_event", new=AsyncMock(return_value=None)):
        report_res = await report_generation_agent.run(
            run_id="run_k8s_1",
            research_query="Kubernetes Architecture",
            specification={"topic": "Kubernetes", "domain": "ai_technology"},
            synthesis={"executive_summary": "Overview", "sections": []},
            citations=[],
            diagrams=rendered,
        )

    assert "## Architecture & Visual Diagrams" in report_res.markdown_content
    assert f"![Kubernetes Control Plane Architecture]({data_uri})" in report_res.markdown_content

    exporter = ReportExportService(export_dir=str(tmp_path))
    report_obj = {
        "id": "rep_k8s",
        "title": report_res.title,
        "executiveSummary": report_res.executive_summary,
        "contentMarkdown": report_res.markdown_content,
        "version": 1,
    }
    html_path, html_sz = exporter.export_html(report_obj, [])
    docx_path, docx_sz = exporter.export_docx(report_obj, [])
    pdf_path, pdf_sz = exporter.export_pdf(report_obj, [])
    assert html_sz > 0 and "<img src=\"data:image/png;base64," in open(html_path, encoding="utf-8").read()
    assert docx_sz > 0
    assert pdf_sz > 0
