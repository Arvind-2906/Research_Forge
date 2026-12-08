"""ResearchForge AI Engine - Discovery Graph Nodes.

LangGraph node functions for Web Research and Document Research agents.
"""

from typing import Dict, Any, List
from graph.state.state import ResearchState
from agents.discovery import web_research_agent, document_research_agent
from utils.logger import logger


async def web_research_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Executes parallel web search queries and deduplicates discovered sources."""
    run_id = state.get("run_id", "default_run")
    workspace_id = state.get("workspace_id")
    user_id = state.get("user_id")
    spec = state.get("research_specification") or {}
    if spec.get("external_search_enabled") is False:
        logger.info(f"[GraphNode:WebResearch] External web search disabled for run {run_id}; skipping.")
        return {
            "discovered_sources": [],
            "current_phase": "SOURCE_DISCOVERY",
            "current_status": "SOURCES_DISCOVERED",
            "active_agents": ["WebResearchAgent"],
        }

    current_iter = state.get("research_iterations", 1)

    # In follow-up iterations, prioritize the targeted follow_up_queries specifically formulated for missing aspects
    follow_ups = state.get("follow_up_queries", [])
    if current_iter > 1 and follow_ups:
        queries = follow_ups
        logger.info(f"[GraphNode:WebResearch] Targeted follow-up iteration {current_iter} with {len(queries)} queries: {queries}")
    else:
        # Prioritize PlannerAgent's sub-question queries ahead of generic IntakeAgent keywords
        plan_queries = (state.get("research_plan") or {}).get("search_queries") or []
        state_queries = state.get("search_queries", [])
        merged: List[str] = []
        seen_q = set()
        for q in list(plan_queries) + list(state_queries):
            q_clean = (q or "").strip()
            q_key = q_clean.lower()
            if q_clean and q_key not in seen_q:
                seen_q.add(q_key)
                merged.append(q_clean)
        queries = merged or [state.get("research_query", "")]

    max_queries = int(state.get("max_queries") or 8)
    logger.info(f"[GraphNode:WebResearch] Executing search for {len(queries)} queries (cap {max_queries}, run {run_id}, iter {current_iter})")
    output = await web_research_agent.run(
        run_id=run_id,
        queries=queries,
        workspace_id=workspace_id,
        user_id=user_id,
        max_results_per_query=5,
        max_queries=max_queries,
    )

    existing_urls = {
        s.get("url") for s in state.get("discovered_sources", []) if s.get("url")
    }
    discovered_sources = []
    for s in output.sources:
        item = s.model_dump()
        url = item.get("url")
        if url and url not in existing_urls:
            existing_urls.add(url)
            discovered_sources.append(item)

    logger.info(
        f"[GraphNode:WebResearch] Pass {current_iter} added {len(discovered_sources)} net-new URLs "
        f"(filtered {len(output.sources) - len(discovered_sources)} already discovered)"
    )

    return {
        "discovered_sources": discovered_sources,
        "current_phase": "SOURCE_DISCOVERY",
        "current_status": "SOURCES_DISCOVERED",
        "active_agents": ["WebResearchAgent"],
    }


async def document_research_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Searches internal workspace documents and vector chunks."""
    run_id = state.get("run_id", "default_run")
    workspace_id = state.get("workspace_id")
    query = state.get("research_query", "")

    logger.info(f"[GraphNode:DocumentResearch] Searching workspace documents for run {run_id}")
    output = await document_research_agent.run(
        run_id=run_id,
        query=query,
        workspace_id=workspace_id,
        limit=5,
    )

    chunks = [c.model_dump() for c in output.chunks]

    return {
        "source_chunks": chunks,
        "current_phase": "DOCUMENT_DISCOVERY",
        "current_status": "DOCUMENTS_RETRIEVED",
        "active_agents": ["DocumentResearchAgent"],
    }

