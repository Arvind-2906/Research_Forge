"""ResearchForge AI Engine - Verification Graph Nodes.

LangGraph node functions for Claim Verification, Contradiction Detection,
and Research Gap Analysis agents.
"""

from typing import Dict, Any, List
from graph.state.state import ResearchState
from agents.verification import verification_agent, contradiction_agent, gap_analysis_agent, coverage_agent
from utils.logger import logger


async def verification_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Rigorously verifies claims against evidence quotes."""
    run_id = state.get("run_id", "default_run")
    claims = state.get("claims", [])
    evidence = state.get("evidence", [])

    logger.info(f"[GraphNode:Verification] Verifying claims for run {run_id}")

    # Pair claims with their evidence
    evidence_by_claim: Dict[str, Dict[str, Any]] = {}
    for ev in evidence:
        cid = ev.get("claim_id")
        if cid and cid not in evidence_by_claim:
            evidence_by_claim[cid] = ev

    pairs = []
    for c in claims:
        cid = c.get("claim_id")
        ev = evidence_by_claim.get(cid, {})
        pairs.append({
            "claim_id": cid,
            "claim_text": c.get("claim_text"),
            "quote": ev.get("quote", ""),
            "source_url": c.get("source_url") or ev.get("source_url", ""),
        })

    output = await verification_agent.run(run_id=run_id, claims_with_evidence=pairs)

    verification_results = [v.model_dump() for v in output.evaluations]

    eval_by_id = {v.claim_id: v for v in output.evaluations}
    updated_claims = []
    for c in claims:
        cid = c.get("claim_id")
        c_copy = dict(c)
        if cid in eval_by_id:
            eval_item = eval_by_id[cid]
            c_copy["status"] = eval_item.status
            c_copy["confidence"] = eval_item.confidence
            c_copy["verification_explanation"] = eval_item.explanation
        updated_claims.append(c_copy)

    return {
        "claims": updated_claims,
        "verification_results": verification_results,
        "current_phase": "CLAIM_VERIFICATION",
        "current_status": "CLAIMS_VERIFIED",
        "active_agents": ["VerificationAgent"],
    }


async def contradiction_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Detects contradictory claims and diverging metrics."""
    run_id = state.get("run_id", "default_run")
    claims = state.get("claims", [])

    logger.info(f"[GraphNode:Contradiction] Checking contradictions for run {run_id}")
    output = await contradiction_agent.run(run_id=run_id, claims=claims)

    contradictions = [item.model_dump() for item in output.items]

    return {
        "contradictions": contradictions,
        "current_phase": "CONTRADICTION_DETECTION",
        "current_status": "CONTRADICTIONS_ANALYZED",
        "active_agents": ["ContradictionAgent"],
    }


async def gap_analysis_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Assesses completeness and determines if another research iteration is needed."""
    run_id = state.get("run_id", "default_run")
    query = state.get("research_query", "")
    plan = state.get("research_plan", {})
    dimensions = plan.get("dimensions", ["General Overview"])
    claims = state.get("claims", [])
    coverage_assessment = state.get("coverage_assessment", {})
    current_iter = state.get("research_iterations", 1)
    max_iter = state.get("max_iterations", 2)

    logger.info(f"[GraphNode:GapAnalysis] Assessing gaps for run {run_id} (iteration {current_iter}/{max_iter})")
    output = await gap_analysis_agent.run(
        run_id=run_id,
        research_query=query,
        dimensions=dimensions,
        verified_claims=claims,
        current_iteration=current_iter,
        max_iterations=max_iter,
        coverage_assessment=coverage_assessment,
    )

    update: Dict[str, Any] = {
        "current_phase": "GAP_ANALYSIS",
        "current_status": "GAP_ANALYSIS_COMPLETED",
        "active_agents": ["GapAnalysisAgent"],
    }

    if output.needs_more_research and output.follow_up_queries:
        logger.info(f"[GraphNode:GapAnalysis] Looping back for iteration {current_iter + 1} with {len(output.follow_up_queries)} targeted queries")
        update["research_iterations"] = current_iter + 1
        update["research_gaps"] = output.identified_gaps
        update["follow_up_queries"] = output.follow_up_queries
        update["search_queries"] = output.follow_up_queries
    else:
        logger.info("[GraphNode:GapAnalysis] No further iterations needed. Proceeding to synthesis.")
        update["research_gaps"] = []
        update["follow_up_queries"] = []

    return update


async def coverage_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Evaluates empirical coverage against all research sub-questions."""
    run_id = state.get("run_id", "default_run")
    query = state.get("research_query", "")
    plan = state.get("research_plan", {})
    sub_questions = plan.get("sub_questions", [])
    if not sub_questions and plan.get("dimensions"):
        sub_questions = [f"What are the concrete findings for dimension: {d}?" for d in plan.get("dimensions", [])]
    claims = state.get("claims", [])
    workspace_id = state.get("workspace_id")

    logger.info(f"[GraphNode:Coverage] Evaluating coverage for run {run_id}")
    output = await coverage_agent.run(
        run_id=run_id,
        research_query=query,
        sub_questions=sub_questions,
        verified_claims=claims,
        workspace_id=workspace_id,
    )

    return {
        "coverage_assessment": output.model_dump(),
        "current_phase": "COVERAGE_VALIDATION",
        "current_status": "COVERAGE_ASSESSED",
        "active_agents": ["CoverageAgent"],
    }

