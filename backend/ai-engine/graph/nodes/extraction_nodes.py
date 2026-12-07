"""ResearchForge AI Engine - Extraction Graph Nodes.

LangGraph node functions for Source Extraction and Evidence Extraction agents.
"""

from typing import Dict, Any, List
from graph.state.state import ResearchState
from agents.extraction import source_extraction_agent, evidence_extraction_agent
from utils.logger import logger


async def source_extraction_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Ingests, scrapes, and cleans full content from newly discovered sources."""
    run_id = state.get("run_id", "default_run")
    workspace_id = state.get("workspace_id")
    user_id = state.get("user_id")
    discovered = state.get("discovered_sources", [])
    already_extracted_urls = {
        s.get("url") for s in state.get("extracted_sources", []) if s.get("url")
    }

    # Prioritize new unextracted URLs (critical during follow-up iterations)
    seen_urls = set(already_extracted_urls)
    sources_to_extract = []
    for s in discovered:
        u = s.get("url")
        if u and u not in seen_urls:
            seen_urls.add(u)
            sources_to_extract.append(s)

    if not sources_to_extract:
        logger.info(
            f"[GraphNode:SourceExtraction] 0 new unextracted URLs found for run {run_id}; skipping redundant scrape."
        )
        return {
            "extracted_sources": [],
            "current_phase": "SOURCE_EXTRACTION",
            "current_status": "SOURCES_EXTRACTED",
            "active_agents": ["SourceExtractionAgent"],
        }

    max_extract = int(state.get("max_extract") or 8)
    logger.info(
        f"[GraphNode:SourceExtraction] Extracting content for {len(sources_to_extract)} new sources "
        f"(cap {max_extract}, skipping {len(already_extracted_urls)} already extracted, run {run_id})"
    )
    output = await source_extraction_agent.run(
        run_id=run_id,
        sources=sources_to_extract,
        workspace_id=workspace_id,
        user_id=user_id,
        max_extract=max_extract,
    )

    extracted_sources = [s.model_dump() for s in output.extracted_sources]

    return {
        "extracted_sources": extracted_sources,
        "current_phase": "SOURCE_EXTRACTION",
        "current_status": "SOURCES_EXTRACTED",
        "active_agents": ["SourceExtractionAgent"],
    }


async def evidence_extraction_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Distills factual claims and quotes from newly extracted sources."""
    run_id = state.get("run_id", "default_run")
    extracted = state.get("extracted_sources", [])
    query = state.get("research_query", "")

    # Include retrieved internal document chunks ONLY if present; prioritize them first so sources[:6] never drops them
    web_sources = list(extracted if extracted else state.get("discovered_sources", []))
    doc_chunks_by_url: Dict[str, Dict[str, Any]] = {}
    for ch in state.get("source_chunks", []):
        doc_url = ch.get("source_url") or (f"doc://chunk/{ch.get('source_id')}" if ch.get("source_id") else None)
        if not doc_url or not ch.get("content"):
            continue
        if doc_url not in doc_chunks_by_url:
            doc_chunks_by_url[doc_url] = {
                "url": doc_url,
                "title": ch.get("source_title") or "Uploaded Document",
                "content": ch["content"],
                "snapshot_id": ch.get("snapshot_id") or None,
            }
        else:
            doc_chunks_by_url[doc_url]["content"] += f"\n\n{ch['content']}"

    if doc_chunks_by_url:
        all_sources = list(doc_chunks_by_url.values())
        seen_doc_urls = {s["url"] for s in all_sources}
        for ws in web_sources:
            u = ws.get("url")
            if u and u not in seen_doc_urls:
                all_sources.append(ws)
                seen_doc_urls.add(u)
    else:
        all_sources = web_sources

    # On follow-up iterations, strictly process newly scraped sources not yet mined for claims
    already_processed_urls = {
        c.get("source_url") for c in state.get("claims", []) if c.get("source_url")
    }
    sources_to_use = [s for s in all_sources if s.get("url") and s.get("url") not in already_processed_urls]

    if not sources_to_use:
        logger.info(
            f"[GraphNode:EvidenceExtraction] 0 new sources to process for run {run_id}; skipping redundant LLM extraction."
        )
        return {
            "claims": [],
            "evidence": [],
            "current_phase": "EVIDENCE_COLLECTION",
            "current_status": "EVIDENCE_EXTRACTED",
            "active_agents": ["EvidenceExtractionAgent"],
        }

    logger.info(
        f"[GraphNode:EvidenceExtraction] Extracting evidence from {len(sources_to_use)} new sources "
        f"(total pool={len(all_sources)}, run {run_id})"
    )
    output = await evidence_extraction_agent.run(
        run_id=run_id,
        sources=sources_to_use,
        research_query=query,
    )

    claims = []
    evidence = []
    for item in output.items:
        claims.append({
            "claim_id": item.claim_id,
            "claim_text": item.claim_text,
            "evidence_id": item.evidence_id,
            "quote": item.quote,
            "source_url": item.source_url,
            "confidence": item.confidence,
            "status": "PENDING",
        })
        evidence.append({
            "evidence_id": item.evidence_id,
            "claim_id": item.claim_id,
            "quote": item.quote,
            "source_url": item.source_url,
            "confidence": item.confidence,
        })

    return {
        "claims": claims,
        "evidence": evidence,
        "current_phase": "EVIDENCE_COLLECTION",
        "current_status": "EVIDENCE_EXTRACTED",
        "active_agents": ["EvidenceExtractionAgent"],
    }

