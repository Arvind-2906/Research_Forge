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
        if c.get("status", "PENDING") != "PENDING":
            continue
        cid = c.get("claim_id")
        ev = evidence_by_claim.get(cid, {})
        pairs.append({
            "claim_id": cid,
            "claim_text": c.get("claim_text"),
            "quote": ev.get("quote", ""),
            "source_url": c.get("source_url") or ev.get("source_url", ""),
        })

    if not pairs:
        logger.info(f"[GraphNode:Verification] 0 PENDING claims to verify for run {run_id}; reusing prior verifications.")
        return {
            "claims": [],
            "verification_results": state.get("verification_results", []),
            "current_phase": "CLAIM_VERIFICATION",
            "current_status": "CLAIMS_VERIFIED",
            "active_agents": ["VerificationAgent"],
        }

    output = await verification_agent.run(run_id=run_id, claims_with_evidence=pairs)

    verification_results = [v.model_dump() for v in output.evaluations]

    eval_by_id = {v.claim_id: v for v in output.evaluations}
    updated_claims = []
    for c in claims:
        if c.get("status", "PENDING") != "PENDING":
            continue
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


async def contradiction_approval_gate_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Pauses workflow via interrupt() when human contradiction approval is enabled."""
    from langgraph.types import interrupt
    from database.repositories import run_repository, event_repository

    run_id = state.get("run_id", "default_run")
    contradictions = state.get("contradictions") or []

    logger.info(
        f"[GraphNode:ContradictionGate] Pausing run {run_id} for human review of {len(contradictions)} contradiction(s)"
    )
    await run_repository.update_status(run_id=run_id, status="PAUSED")
    await event_repository.create_event(
        run_id=run_id,
        event_type="run.status_changed",
        message="Pipeline paused at Contradiction Human Gate awaiting review.",
        agent_name="ContradictionGate",
        severity="WARNING",
        payload={"previous_status": "VERIFYING", "new_status": "PAUSED", "gate": "CONTRADICTION_HUMAN_GATE"},
    )
    await event_repository.create_event(
        run_id=run_id,
        event_type="WAITING_FOR_CONTRADICTION_APPROVAL",
        message=f"Human Gate triggered: {len(contradictions)} contradiction(s) detected across sources. Review and approve to continue.",
        agent_name="ContradictionGate",
        severity="WARNING",
        payload={
            "contradiction_count": len(contradictions),
            "contradictions": contradictions,
        },
    )

    decision = interrupt({
        "type": "CONTRADICTION_APPROVAL_REQUIRED",
        "run_id": run_id,
        "contradictions": contradictions,
    })

    resolution_notes = ""
    if isinstance(decision, dict):
        resolution_notes = str(decision.get("notes") or decision.get("guidance") or "").strip()

    logger.info(f"[GraphNode:ContradictionGate] Run {run_id} approved by human reviewer (notes={bool(resolution_notes)})")
    await run_repository.update_status(run_id=run_id, status="VERIFYING")
    await event_repository.create_event(
        run_id=run_id,
        event_type="CONTRADICTION_APPROVED",
        message="Human reviewer approved continuing past detected contradictions."
        + (f" Guidance: {resolution_notes}" if resolution_notes else ""),
        agent_name="ContradictionGate",
        payload={"notes": resolution_notes},
    )

    return {
        "contradiction_approved": True,
        "contradiction_resolution_notes": resolution_notes or None,
        "current_phase": "CONTRADICTION_RESOLVED",
        "current_status": "CONTRADICTION_APPROVED",
    }


async def gap_analysis_node(state: ResearchState) -> Dict[str, Any]:
    """LangGraph node: Assesses completeness and determines if another research iteration is needed."""
    run_id = state.get("run_id", "default_run")
    query = state.get("research_query", "")
    plan = state.get("research_plan", {})
    dimensions = plan.get("dimensions", ["General Overview"])
    claims = state.get("claims", [])
    coverage_assessment = state.get("coverage_assessment", {})
    sources_count = len(state.get("extracted_sources", []) or state.get("discovered_sources", []))
    executed_queries = state.get("search_queries", [])
    current_iter = max(1, int(state.get("research_iterations", 1) or 1))
    max_iter = min(2, max(1, int(state.get("max_iterations", 2) or 2)))
    exec_meta = state.get("execution_metadata") or {}
    target_conf = float(exec_meta.get("target_confidence", 0.85) or 0.85)

    logger.info(f"[GraphNode:GapAnalysis] Assessing gaps for run {run_id} (pass {current_iter}/{max_iter}, target_conf={target_conf})")
    output = await gap_analysis_agent.run(
        run_id=run_id,
        research_query=query,
        dimensions=dimensions,
        verified_claims=claims,
        current_iteration=current_iter,
        max_iterations=max_iter,
        coverage_assessment=coverage_assessment,
        sources_count=sources_count,
        target_confidence=target_conf,
        executed_queries=executed_queries,
        research_depth=state.get("research_depth", "standard"),
    )

    update: Dict[str, Any] = {
        "current_phase": "GAP_ANALYSIS",
        "current_status": "GAP_ANALYSIS_COMPLETED",
        "active_agents": ["GapAnalysisAgent"],
        "needs_follow_up": bool(output.needs_more_research and output.follow_up_queries),
    }

    if output.needs_more_research and output.follow_up_queries:
        logger.info(f"[GraphNode:GapAnalysis] Looping back for pass {current_iter + 1}/{max_iter} with {len(output.follow_up_queries)} targeted queries")
        update["research_iterations"] = current_iter + 1
        update["research_gaps"] = output.identified_gaps
        update["follow_up_queries"] = output.follow_up_queries
        update["search_queries"] = output.follow_up_queries
    else:
        logger.info(f"[GraphNode:GapAnalysis] No further passes (pass {current_iter}/{max_iter}). Proceeding to synthesis.")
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

