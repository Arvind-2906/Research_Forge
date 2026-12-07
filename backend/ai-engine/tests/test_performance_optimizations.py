"""Regression tests for ResearchForge AI Engine latency & batch-DB optimizations."""

import asyncio
import time
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from agents.discovery.web_research_agent import web_research_agent
from agents.extraction.source_extraction_agent import source_extraction_agent
from agents.reporting.diagram_agent import (
    DiagramPlanOutput,
    PlannedDiagram,
    diagram_generation_agent,
)
from database.repositories.claim_repository import claim_repository
from database.repositories.event_repository import event_repository
from database.repositories.source_repository import source_repository
from mcp.manager import MCPManager
from schemas.mcp import MCPToolDefinition, MCPToolResult
from schemas.execution import ExecuteRunRequest
from services.execution_service import ExecutionService


class _FakeCursor:
    def __init__(self, fetchone_results=None, fetchall_results=None):
        self.executed = []
        self.executemany_calls = []
        self._fetchone_results = list(fetchone_results or [])
        self._fetchall_results = list(fetchall_results or [])

    async def execute(self, query, params=None):
        self.executed.append((query, params))

    async def executemany(self, query, params_list):
        self.executemany_calls.append((query, params_list))

    async def fetchone(self):
        return self._fetchone_results.pop(0) if self._fetchone_results else None

    async def fetchall(self):
        return self._fetchall_results.pop(0) if self._fetchall_results else []


class _FakeConnection:
    def __init__(self, cursor: _FakeCursor):
        self._cursor = cursor

    @asynccontextmanager
    async def transaction(self):
        yield self

    @asynccontextmanager
    async def cursor(self, **kwargs):
        yield self._cursor


def _make_fake_db(cursor: _FakeCursor):
    fake_db = MagicMock()

    @asynccontextmanager
    async def _get_connection():
        yield _FakeConnection(cursor)

    fake_db.get_connection = _get_connection
    return fake_db


@pytest.mark.asyncio
async def test_bulk_upsert_and_link_sources_dedups_and_uses_two_queries():
    _, h1, _ = source_repository.canonicalize_url("https://example.com/page")
    _, h2, _ = source_repository.canonicalize_url("https://kubernetes.io/docs/home/")
    cursor = _FakeCursor(fetchall_results=[[
        {"id": "src_a", "canonicalUrlHash": h1},
        {"id": "src_b", "canonicalUrlHash": h2},
    ]])
    fake_db = _make_fake_db(cursor)

    with patch("database.repositories.source_repository.db", fake_db):
        count = await source_repository.bulk_upsert_and_link_sources(
            workspace_id="ws_1",
            run_id="run_1",
            sources=[
                {"url": "https://example.com/page/", "title": "First", "score": 0.9},
                {"url": "https://example.com/page#section", "title": "Duplicate canonical", "score": 0.7},
                {"url": "https://kubernetes.io/docs/home/", "title": "K8s", "score": 0.95},
            ],
        )

    assert count == 2
    assert len(cursor.executed) == 2
    upsert_sql, upsert_params = cursor.executed[0]
    link_sql, link_params = cursor.executed[1]
    assert 'INSERT INTO "ResearchSource"' in upsert_sql
    assert 'INSERT INTO "ResearchRunSource"' in link_sql
    # Canonical deduplication reduced 3 inputs down to 2 array entries
    assert len(upsert_params[0]) == 2
    assert link_params[4] == ["src_a", "src_b"]


@pytest.mark.asyncio
async def test_create_events_batch_assigns_monotonic_sequences_in_one_transaction():
    cursor = _FakeCursor(
        fetchone_results=[{"max_seq": 10}],
        fetchall_results=[[
            {"id": "evt_1", "sequence": 11, "eventType": "agent.completed"},
            {"id": "evt_2", "sequence": 12, "eventType": "agent.progress"},
            {"id": "evt_3", "sequence": 13, "eventType": "source.discovered"},
        ]],
    )
    fake_db = _make_fake_db(cursor)
    published = []

    async def _fake_publish(run_id, ev):
        published.append((run_id, ev["sequence"]))

    with (
        patch("database.repositories.event_repository.db", fake_db),
        patch("services.event_bus.event_bus.publish", side_effect=_fake_publish),
    ):
        rows = await event_repository.create_events_batch(
            "run_seq",
            [
                {"event_type": "agent.completed", "message": "done", "agent_name": "web"},
                {"event_type": "agent.progress", "message": "30%", "agent_name": "web"},
                {"event_type": "source.discovered", "message": "found", "agent_name": "web"},
            ],
        )

    assert [r["sequence"] for r in rows] == [11, 12, 13]
    assert published == [("run_seq", 11), ("run_seq", 12), ("run_seq", 13)]
    # lock + max_seq + single UNNEST insert = 3 SQL statements in 1 transaction
    assert len(cursor.executed) == 3
    insert_sql, insert_params = cursor.executed[2]
    assert "UNNEST" in insert_sql
    assert insert_params[3] == [11, 12, 13]


@pytest.mark.asyncio
async def test_bulk_update_claim_statuses_uses_executemany():
    cursor = _FakeCursor()
    fake_db = _make_fake_db(cursor)

    with patch("database.repositories.claim_repository.db", fake_db):
        updated = await claim_repository.bulk_update_claim_statuses([
            ("clm_1", "VERIFIED", 0.92, "Strong primary docs"),
            ("clm_2", "PARTIAL", 0.65, "Needs more support"),
        ])

    assert updated == 2
    assert len(cursor.executemany_calls) == 1
    sql, params_list = cursor.executemany_calls[0]
    assert 'UPDATE "ResearchClaim"' in sql
    assert len(params_list) == 2
    assert params_list[0][0] == "VERIFIED"
    assert params_list[1][4] == "clm_2"


@pytest.mark.asyncio
async def test_web_research_agent_runs_queries_in_parallel_and_batch_persists():
    async def _slow_invoke(tool_name, arguments, **kwargs):
        await asyncio.sleep(0.15)
        q = arguments["query"]
        return SimpleNamespace(
            status="SUCCESS",
            result={"data": {"results": [{"url": f"https://docs.example.com/{q}", "title": q, "score": 0.9}]}},
            error=None,
        )

    mock_bulk = AsyncMock(return_value=4)
    mock_evt = AsyncMock()

    with (
        patch("agents.discovery.web_research_agent.mcp_manager.initialize", new=AsyncMock()),
        patch("agents.discovery.web_research_agent.mcp_manager.invoke_tool", side_effect=_slow_invoke),
        patch("agents.discovery.web_research_agent.source_repository.bulk_upsert_and_link_sources", mock_bulk),
        patch("agents.discovery.web_research_agent.event_repository.create_event", mock_evt),
    ):
        t0 = time.perf_counter()
        out = await web_research_agent.run(
            run_id="run_fast",
            queries=["q1", "q2", "q3", "q4", "q5"],
            workspace_id="ws_1",
            max_queries=4,
        )
        elapsed = time.perf_counter() - t0

    assert len(out.queries_executed) == 4
    assert out.total_discovered == 4
    # 4 queries * 0.15s sequentially = 0.60s; parallel with semaphore(4) should finish in < 0.38s
    assert elapsed < 0.38
    mock_bulk.assert_awaited_once()
    assert len(mock_bulk.call_args.kwargs["sources"]) == 4


@pytest.mark.asyncio
async def test_source_extraction_agent_scrapes_concurrently_and_enforces_cap():
    async def _slow_firecrawl(tool_name, arguments, **kwargs):
        await asyncio.sleep(0.15)
        url = arguments["url"]
        return SimpleNamespace(
            status="SUCCESS",
            result={"data": {"markdown": f"Detailed verified content from {url}", "metadata": {}}},
            error=None,
        )

    sources = [{"url": f"https://example.com/doc/{i}", "title": f"Doc {i}", "score": 0.9 - i * 0.05} for i in range(6)]

    with (
        patch("agents.extraction.source_extraction_agent.mcp_manager.initialize", new=AsyncMock()),
        patch("agents.extraction.source_extraction_agent.mcp_manager.invoke_tool", side_effect=_slow_firecrawl),
        patch("agents.extraction.source_extraction_agent.source_repository.get_or_create_source", new=AsyncMock(return_value={"id": "src_1"})),
        patch("agents.extraction.source_extraction_agent.source_repository.create_snapshot", new=AsyncMock(return_value={"id": "snp_1"})),
        patch("agents.extraction.source_extraction_agent.event_repository.create_event", new=AsyncMock()),
    ):
        t0 = time.perf_counter()
        out = await source_extraction_agent.run(
            run_id="run_ext",
            sources=sources,
            workspace_id="ws_1",
            max_extract=4,
        )
        elapsed = time.perf_counter() - t0

    assert out.total_extracted == 4
    assert elapsed < 0.38


@pytest.mark.asyncio
async def test_diagram_agent_parallel_kroki_and_zero_cap():
    zero_res = await diagram_generation_agent.run(
        run_id="run_diag_0",
        research_query="Architecture of X",
        synthesis={"executive_summary": "Summary", "sections": []},
        max_diagrams=0,
    )
    assert zero_res == []

    fake_plan = DiagramPlanOutput(
        should_include=True,
        diagrams=[
            PlannedDiagram(title="Arch", caption="Arch diagram", diagram_type="mermaid", diagram_source="flowchart LR\nA-->B"),
            PlannedDiagram(title="Flow", caption="Flow diagram", diagram_type="mermaid", diagram_source="sequenceDiagram\nA->>B: ping"),
        ],
    )

    async def _slow_kroki(tool_name, arguments, **kwargs):
        await asyncio.sleep(0.15)
        return SimpleNamespace(status="SUCCESS", result={"data": {"data_uri": "data:image/png;base64,ZmFrZQ=="}}, error=None)

    with (
        patch("agents.reporting.diagram_agent.llm_service.ainvoke_structured", new=AsyncMock(return_value=SimpleNamespace(parsed=fake_plan))),
        patch("agents.reporting.diagram_agent.mcp_manager.initialize", new=AsyncMock()),
        patch("agents.reporting.diagram_agent.mcp_manager.invoke_tool", side_effect=_slow_kroki),
        patch("agents.reporting.diagram_agent.event_repository.create_event", new=AsyncMock()),
    ):
        t0 = time.perf_counter()
        rendered = await diagram_generation_agent.run(
            run_id="run_diag_2",
            research_query="Architecture of X",
            synthesis={"executive_summary": "Summary", "sections": [{"title": "Overview", "content": "A -> B"}]},
            max_diagrams=2,
        )
        elapsed = time.perf_counter() - t0

    assert len(rendered) == 2
    assert elapsed < 0.28


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "config,expected_iter,expected_queries,expected_extract,expected_diag",
    [
        ({"researchDepth": "shallow", "maxIterations": 2}, 1, 3, 4, 1),
        ({"researchDepth": "quick", "maxIterations": 2}, 1, 3, 4, 1),
        ({"researchDepth": "standard", "maxIterations": 2}, 1, 5, 5, 2),
        ({"researchDepth": "deep", "maxIterations": 2}, 2, 8, 8, 2),
        ({"researchDepth": "comprehensive"}, 2, 8, 8, 2),
    ],
)
async def test_execution_service_depth_profiles(config, expected_iter, expected_queries, expected_extract, expected_diag):
    svc = ExecutionService()
    captured_states = []

    async def _fake_lifecycle(self, run_id, thread_id, initial_state):
        captured_states.append(initial_state)

    with (
        patch("services.execution_service.run_repository.get_run", new=AsyncMock(return_value={
            "id": "run_depth",
            "workspaceId": "ws_1",
            "projectId": "prj_1",
            "question": "What is Kubernetes?",
            "configuration": config,
        })),
        patch("services.execution_service.run_repository.update_status", new=AsyncMock()),
        patch("services.execution_service.event_repository.create_event", new=AsyncMock()),
        patch.object(ExecutionService, "_run_graph_lifecycle", _fake_lifecycle),
    ):
        await svc.execute_run(ExecuteRunRequest(run_id="run_depth", user_id="usr_1"))
        await asyncio.sleep(0)  # allow scheduled lifecycle task to run

    assert len(captured_states) == 1
    st = captured_states[0]
    assert st["max_iterations"] == expected_iter
    assert st["max_queries"] == expected_queries
    assert st["max_extract"] == expected_extract
    assert st["max_diagrams"] == expected_diag


@pytest.mark.asyncio
async def test_handle_node_event_batches_events():
    svc = ExecutionService()
    batch_mock = AsyncMock(return_value=[])

    with patch("services.execution_service.event_repository.create_events_batch", batch_mock):
        await svc._handle_node_event(
            "run_evt",
            "web_research",
            {"current_phase": "DISCOVERY", "current_status": "SOURCES_DISCOVERED", "discovered_sources": [{"url": "https://a.com"}]},
        )

    batch_mock.assert_awaited_once()
    run_id_arg, events_arg = batch_mock.call_args.args
    assert run_id_arg == "run_evt"
    assert [e["event_type"] for e in events_arg] == [
        "agent.completed",
        "agent.progress",
        "source.discovered",
    ]


@pytest.mark.asyncio
async def test_mcp_manager_parallelizes_lookups_and_completion():
    mgr = MCPManager()
    tool_def = MCPToolDefinition(
        name="tavily_search",
        provider="tavily",
        description="search",
        input_schema={},
        required_role="MEMBER",
    )

    class _SlowClient:
        is_connected = True

        async def call_tool(self, name, args):
            await asyncio.sleep(0.12)
            return MCPToolResult(success=True, data={"results": []}, source_urls=[])

    slow_client = _SlowClient()
    mgr._initialized = True

    async def _slow_ws(**kwargs):
        await asyncio.sleep(0.10)
        return {"workspace_id": "ws_1", "workspace_role": "OWNER"}

    async def _slow_tool_rec(**kwargs):
        await asyncio.sleep(0.10)
        return {"serverId": "srv_1", "toolId": "tl_1"}

    async def _slow_create_evt(**kwargs):
        await asyncio.sleep(0.10)
        return {"id": "evt_1"}

    async def _slow_complete(**kwargs):
        await asyncio.sleep(0.10)
        return {}

    with (
        patch("mcp.manager.tool_registry.get_tool", return_value=tool_def),
        patch("mcp.manager.tool_registry.get_client_for_tool", return_value=slow_client),
        patch("mcp.manager.mcp_router.validate_tool_input"),
        patch("mcp.manager.permission_checker.evaluate_permission", new=AsyncMock(return_value=SimpleNamespace(is_allowed=True, requires_approval=False, reason="ok"))),
        patch("mcp.manager.mcp_repository.resolve_workspace_context", side_effect=_slow_ws),
        patch("mcp.manager.mcp_repository.resolve_tool_record", side_effect=_slow_tool_rec),
        patch("mcp.manager.mcp_repository.create_tool_call", new=AsyncMock(return_value={"id": "tc_1"})),
        patch("mcp.manager.mcp_repository.complete_tool_call", side_effect=_slow_complete),
        patch("mcp.manager.event_repository.create_event", side_effect=_slow_create_evt),
    ):
        t0 = time.perf_counter()
        resp = await mgr.invoke_tool(
            tool_name="tavily_search",
            arguments={"query": "k8s"},
            run_id="run_1",
            user_id="usr_1",
            workspace_id="ws_1",
        )
        elapsed = time.perf_counter() - t0

    assert resp.status == "SUCCESS"
    # Parallel stages: max(0.10,0.10) + max(0.10,0.12) + max(0.10,0.10) = ~0.32s (vs ~0.62s sequential)
    assert elapsed < 0.45
