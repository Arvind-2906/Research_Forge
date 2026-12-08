"""ResearchForge AI Engine - Web Research Agent.

Executes search queries across Tavily and Exa providers, deduplicates URLs,
extracts source metadata, and persists discovered sources in Neon PostgreSQL.
"""

import asyncio
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field

from mcp.manager import mcp_manager
from database.repositories import source_repository, event_repository, run_repository
from utils.logger import logger


class DiscoveredSourceItem(BaseModel):
    url: str
    title: Optional[str] = None
    snippet: Optional[str] = None
    author: Optional[str] = None
    published_date: Optional[str] = None
    score: Optional[float] = None
    provider: str = "web_search"
    query_index: int = 0


class WebResearchOutput(BaseModel):
    queries_executed: List[str]
    total_discovered: int
    sources: List[DiscoveredSourceItem]


class WebResearchAgent:
    """Agent responsible for multi-source web discovery and deduplication."""

    async def run(
        self,
        run_id: str,
        queries: List[str],
        workspace_id: Optional[str] = None,
        user_id: Optional[str] = None,
        max_results_per_query: int = 5,
        max_queries: int = 8,
    ) -> WebResearchOutput:
        """Executes search queries in parallel, deduplicates results, and batch-persists sources."""
        clean_queries = [q.strip() for q in (queries or []) if q and q.strip()][:max(1, max_queries)]
        logger.info(f"[WebResearchAgent] Running parallel discovery with {len(clean_queries)} queries for run {run_id}")
        discovered_by_url: Dict[str, DiscoveredSourceItem] = {}

        # Make sure MCP manager is ready
        await mcp_manager.initialize()

        sem = asyncio.Semaphore(4)

        async def _run_single_query(q_idx: int, query_str: str) -> tuple[int, List[Dict[str, Any]]]:
            async with sem:
                logger.info(f"[WebResearchAgent] Executing query: '{query_str}'")
                resp = await mcp_manager.invoke_tool(
                    tool_name="tavily_search",
                    arguments={"query": query_str, "max_results": max_results_per_query},
                    run_id=run_id,
                    user_id=user_id,
                    workspace_id=workspace_id,
                )
                if resp.status in ("SUCCESS", "COMPLETED") and isinstance(resp.result, dict):
                    data = resp.result.get("data") if "data" in resp.result else resp.result
                    return q_idx, (data.get("results", []) if isinstance(data, dict) else [])

                logger.warning(f"[WebResearchAgent] Tavily search issue ({resp.error}), falling back to Exa")
                exa_resp = await mcp_manager.invoke_tool(
                    tool_name="exa_search",
                    arguments={"query": query_str, "num_results": max_results_per_query},
                    run_id=run_id,
                    user_id=user_id,
                    workspace_id=workspace_id,
                )
                if exa_resp.status in ("SUCCESS", "COMPLETED") and isinstance(exa_resp.result, dict):
                    data = exa_resp.result.get("data") if "data" in exa_resp.result else exa_resp.result
                    return q_idx, (data.get("results", []) if isinstance(data, dict) else [])
                return q_idx, []

        per_query_results = await asyncio.gather(*[_run_single_query(idx, q) for idx, q in enumerate(clean_queries)])
        for q_idx, results in per_query_results:
            for item in results:
                url = item.get("url")
                if not url:
                    continue
                canonical_url, _, _ = source_repository.canonicalize_url(url)
                if canonical_url not in discovered_by_url:
                    discovered_by_url[canonical_url] = DiscoveredSourceItem(
                        url=canonical_url,
                        title=item.get("title") or item.get("url"),
                        snippet=item.get("content") or item.get("snippet") or item.get("text"),
                        author=item.get("author"),
                        published_date=item.get("published_date") or item.get("publishedDate"),
                        score=item.get("score"),
                        provider="tavily" if "score" in item else "exa",
                        query_index=q_idx,
                    )

        # Batch-persist discovered sources in Neon PostgreSQL if workspace_id is provided
        sources_list = list(discovered_by_url.values())
        if not workspace_id and run_id:
            try:
                run_obj = await run_repository.get_run(run_id)
                workspace_id = run_obj.get("workspaceId") if run_obj else None
            except Exception:
                pass

        if workspace_id and sources_list:
            try:
                await source_repository.bulk_upsert_and_link_sources(
                    workspace_id=workspace_id,
                    run_id=run_id,
                    sources=[
                        {
                            "url": s.url,
                            "title": s.title,
                            "author": s.author,
                            "source_type": "WEB",
                            "score": s.score,
                            "metadata": {"provider": s.provider, "snippet": s.snippet, "score": s.score},
                        }
                        for s in sources_list
                    ],
                    discovery_method="WEB_SEARCH",
                )
            except Exception as e:
                logger.warning(f"[WebResearchAgent] Failed batch source persistence: {e}")

        # Emit audit event
        await event_repository.create_event(
            run_id=run_id,
            event_type="SOURCES_DISCOVERED",
            message=f"Discovered {len(sources_list)} unique sources across {len(clean_queries)} queries",
            agent_name="WebResearchAgent",
            payload={"queries_count": len(clean_queries), "sources_count": len(sources_list)},
        )

        return WebResearchOutput(
            queries_executed=clean_queries,
            total_discovered=len(sources_list),
            sources=sources_list,
        )


web_research_agent = WebResearchAgent()

