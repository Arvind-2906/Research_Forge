"""ResearchForge AI Engine - LangGraph Conditional Edges.

Implements deterministic routing functions for plan approval, research loops,
and report quality finalization.
"""

from typing import Literal
from langgraph.graph import END
from graph.state.state import ResearchState
from utils.logger import logger


def route_after_planning(state: ResearchState) -> str:
    """Routes to approval check or directly to coordinator."""
    requires_approval = state.get("requires_approval", False)
    plan_approved = state.get("plan_approved", False)

    if requires_approval and not plan_approved:
        logger.info("[Routing] Plan requires user approval - interrupting workflow")
        return "plan_approval_gate"

    logger.info("[Routing] Plan approved (or auto-approved) - proceeding to coordinator")
    return "coordinator"


def route_after_contradiction(state: ResearchState) -> str:
    """Pauses for human approval if contradiction_gate is 'human' and contradictions exist."""
    gate_mode = str(state.get("contradiction_gate") or "autonomous").strip().lower()
    contradictions = state.get("contradictions") or []
    already_approved = bool(state.get("contradiction_approved", False))

    if gate_mode == "human" and len(contradictions) > 0 and not already_approved:
        logger.info(
            f"[Routing] Human contradiction gate triggered ({len(contradictions)} contradictions detected)"
        )
        return "contradiction_approval_gate"

    return "coverage"


HARD_MAX_PASSES = 2


def route_after_gap_analysis(state: ResearchState) -> str:
    """Evaluates whether a follow-up pass is needed, strictly capped at 2 total passes."""
    needs_follow_up = state.get("needs_follow_up", False)
    gaps = state.get("research_gaps", [])
    follow_ups = state.get("follow_up_queries", [])
    current_iter = state.get("research_iterations", 1)
    effective_max = min(HARD_MAX_PASSES, max(1, int(state.get("max_iterations", HARD_MAX_PASSES) or HARD_MAX_PASSES)))

    if (needs_follow_up or gaps) and follow_ups and current_iter <= effective_max:
        logger.info(
            f"[Routing] Follow-up required ({len(gaps)} gaps) for pass {current_iter}/{effective_max}. Looping back to web_research."
        )
        return "web_research"

    logger.info(f"[Routing] Research complete (pass {current_iter}/{effective_max}). Proceeding to synthesis.")
    return "synthesis"


def route_after_quality_review(state: ResearchState) -> str:
    """Determines if report is final or requires conclusion."""
    review = state.get("quality_review", {})
    passed = review.get("passed", True)

    if passed:
        logger.info("[Routing] Quality review passed. Finalizing research workflow.")
    else:
        logger.warning(f"[Routing] Quality review scored {review.get('score')}/100. Concluding with review notes.")

    return END

