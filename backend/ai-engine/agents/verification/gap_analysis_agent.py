"""ResearchForge AI Engine - Research Gap Analysis Agent.

Assesses research completeness against the original objective, identifies
information voids, and decides whether an additional targeted research iteration is warranted.
"""

from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field

from services.llm_service import llm_service
from schemas.llm import ModelRole
from database.repositories import event_repository
from utils.logger import logger


class GapAnalysisLLMOutput(BaseModel):
    objective_satisfied: bool = Field(description="True if the primary research questions are adequately answered")
    confidence_level: float = Field(description="Overall completeness confidence score from 0.0 to 1.0")
    identified_gaps: List[str] = Field(default_factory=list, description="Specific sub-questions or topics with insufficient evidence")
    recommended_search_queries: List[str] = Field(default_factory=list, description="Targeted queries to address missing information")


class GapAnalysisOutput(BaseModel):
    needs_more_research: bool
    current_iteration: int
    max_iterations: int
    identified_gaps: List[str]
    follow_up_queries: List[str]


class ResearchGapAnalysisAgent:
    """Agent that identifies empirical gaps and controls the research loop."""

    async def run(
        self,
        run_id: str,
        research_query: str,
        dimensions: List[str],
        verified_claims: List[Dict[str, Any]],
        current_iteration: int = 1,
        max_iterations: int = 2,
        coverage_assessment: Optional[Dict[str, Any]] = None,
    ) -> GapAnalysisOutput:
        """Determines if the research is complete or requires another loop."""
        logger.info(f"[GapAnalysisAgent] Analyzing gaps for run {run_id} (iteration {current_iteration}/{max_iterations})")

        # Hard stop if we reached max iterations
        if current_iteration >= max_iterations:
            logger.info(f"[GapAnalysisAgent] Max iterations ({max_iterations}) reached. Proceeding to synthesis.")
            return GapAnalysisOutput(
                needs_more_research=False,
                current_iteration=current_iteration,
                max_iterations=max_iterations,
                identified_gaps=[],
                follow_up_queries=[],
            )

        # Extract audit signals from CoverageAgent if available
        coverage_score = 1.0
        missing_aspects = []
        unanswered_questions = []

        if coverage_assessment:
            coverage_score = coverage_assessment.get("coverage_score", 1.0)
            missing_aspects = coverage_assessment.get("missing_aspects", [])
            evals = coverage_assessment.get("evaluations", [])
            for e in evals:
                st = (e.get("status") or "").upper()
                if st in ("PARTIALLY_ANSWERED", "UNANSWERED"):
                    unanswered_questions.append({
                        "question": e.get("question"),
                        "status": st,
                        "current_findings": e.get("grounded_summary", "")[:150],
                    })

        # If coverage is already 85%+ with no major missing aspects, no follow-up loop needed
        if coverage_assessment and coverage_score >= 0.85 and not missing_aspects and not unanswered_questions:
            logger.info(f"[GapAnalysisAgent] High coverage score ({coverage_score*100:.1f}%) with 0 gaps. Proceeding to synthesis.")
            return GapAnalysisOutput(
                needs_more_research=False,
                current_iteration=current_iteration,
                max_iterations=max_iterations,
                identified_gaps=[],
                follow_up_queries=[],
            )

        claims_summary = [c.get("claim_text") or c.get("claim", "") for c in verified_claims[:20]]

        prompt = f"""
You are the Research Gap Analysis Agent for ResearchForge.
Evaluate whether the verified evidence collected so far sufficiently answers the research question across all target dimensions.

Research Question:
"{research_query}"

Current Empirical Coverage:
- Coverage Score: {coverage_score * 100:.1f}%
- Identified Missing Aspects: {missing_aspects}
- Sub-Questions Needing Evidence: {unanswered_questions}

Target Dimensions:
{dimensions}

Sample Verified Claims Collected So Far:
{claims_summary}

Determine:
1. Is the objective satisfactorily answered with strong evidence? (Mark objective_satisfied=True ONLY if all core dimensions are supported).
2. If NOT, identify up to 3 critical missing information gaps and formulate 2-3 precise, high-yield search queries to fill them.
   - Use exact proper nouns, entity names, or official terms.
   - Target primary authoritative domains (e.g. Liquipedia, standings, arXiv, GitHub, EUR-Lex) if relevant.
   - Avoid generic overview queries.
"""
        result = await llm_service.ainvoke_structured(
            messages=prompt,
            schema=GapAnalysisLLMOutput,
            role=ModelRole.LIGHTWEIGHT,
            temperature=0.1,
        )

        parsed = result.parsed
        gaps = parsed.identified_gaps or missing_aspects
        queries = parsed.recommended_search_queries

        # Fallback queries if LLM didn't produce queries but gaps exist
        if not queries and (missing_aspects or unanswered_questions):
            fallback_items = missing_aspects or [q.get("question") for q in unanswered_questions]
            queries = [f"{research_query} {aspect}" for aspect in fallback_items[:3]]

        needs_more = (
            (not parsed.objective_satisfied or coverage_score < 0.85 or len(unanswered_questions) > 0)
            and len(queries) > 0
            and current_iteration < max_iterations
        )

        try:
            await event_repository.create_event(
                run_id=run_id,
                event_type="GAP_ANALYSIS_COMPLETED",
                message=f"Gap analysis completed. Needs more research: {needs_more} (iteration {current_iteration}/{max_iterations}, coverage: {coverage_score*100:.1f}%)",
                agent_name="GapAnalysisAgent",
                payload={
                    "needs_more": needs_more,
                    "iteration": current_iteration,
                    "coverage_score": coverage_score,
                    "gaps": gaps,
                    "queries": queries,
                },
            )
        except Exception as e_err:
            logger.debug(f"[GapAnalysisAgent] Event logging notice: {e_err}")

        return GapAnalysisOutput(
            needs_more_research=needs_more,
            current_iteration=current_iteration,
            max_iterations=max_iterations,
            identified_gaps=gaps if needs_more else [],
            follow_up_queries=queries if needs_more else [],
        )


gap_analysis_agent = ResearchGapAnalysisAgent()

