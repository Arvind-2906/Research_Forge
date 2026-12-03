"""ResearchForge AI Engine - Research Synthesis Agent.

Synthesizes verified empirical claims into cohesive, structured thematic sections
with explicit evidence attribution and strict provenance grounding.
"""

from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field

from services.llm_service import llm_service
from schemas.llm import ModelRole
from database.repositories import event_repository
from utils.logger import logger


class SynthesisSection(BaseModel):
    title: str = Field(description="Thematic section heading reflecting the specific topic dimension")
    content: str = Field(description="Synthesized analytical text with inline evidence citations (e.g. [Evidence: evi_123])")
    key_findings: List[str] = Field(description="Bullet points of concrete, verified findings in this section")
    cited_evidence_ids: List[str] = Field(default_factory=list, description="IDs of evidence referenced in this section")


class ResearchSynthesisOutput(BaseModel):
    executive_summary: str = Field(description="Comprehensive synthesis executive summary grounded in factual findings")
    sections: List[SynthesisSection] = Field(description="Thematic analytical sections")
    synthesis_narrative: str = Field(description="Full synthesized body text")


class ResearchSynthesisAgent:
    """Agent that integrates verified empirical evidence into structured insights."""

    async def run(
        self,
        run_id: str,
        research_query: str,
        dimensions: List[str],
        verified_claims: List[Dict[str, Any]],
        contradictions: Optional[List[Dict[str, Any]]] = None,
        evidence_pool: Optional[List[Dict[str, Any]]] = None,
        human_guidance: Optional[str] = None,
    ) -> ResearchSynthesisOutput:
        """Synthesizes verified findings into thematic sections."""
        logger.info(f"[SynthesisAgent] Synthesizing {len(verified_claims)} claims for run {run_id}")

        # Map claims to real evidence IDs
        evidence_by_claim: Dict[str, str] = {}
        if evidence_pool:
            for ev in evidence_pool:
                cid = ev.get("claim_id")
                eid = ev.get("evidence_id") or ev.get("id")
                if cid and eid and cid not in evidence_by_claim:
                    evidence_by_claim[cid] = eid

        # Prioritize verified & partially-verified claims, including newest Pass 2 claims (up to 45)
        verified_first = [
            c for c in verified_claims if c.get("status") in ("VERIFIED", "PARTIALLY_VERIFIED")
        ]
        other_claims = [
            c for c in verified_claims if c.get("status") not in ("VERIFIED", "PARTIALLY_VERIFIED")
        ]
        selected_claims = (verified_first + other_claims)[:45]

        claims_context = []
        for idx, c in enumerate(selected_claims, 1):
            cid = c.get("claim_id") or f"c_{idx}"
            eid = c.get("evidence_id") or evidence_by_claim.get(cid) or f"evi_{cid}"
            text = c.get("claim_text") or c.get("claim", "")
            quote = c.get("quote", "")
            url = c.get("source_url", "")
            status = c.get("status", "VERIFIED")
            claims_context.append(
                f"- [Evidence ID: {eid} | Status: {status}]: {text}\n"
                f"  Exact Quote: \"{quote[:180]}\" (Source: {url})"
            )

        contradictions_context = ""
        if contradictions:
            contradictions_context = "\nNoted Contradictions & Divergences:\n" + "\n".join(
                [f"- {item.get('topic')}: {item.get('nature_of_conflict')}" for item in contradictions[:5]]
            )
        if human_guidance:
            contradictions_context += (
                f"\nHuman Reviewer Contradiction Guidance (Prioritize this editorial decision): {human_guidance}"
            )

        prompt = f"""
You are the Senior Research Synthesis Agent for ResearchForge.
Your task is to synthesize the verified evidence below into a concrete, highly informative, fact-grounded research narrative answering:
"{research_query}"

Research Dimensions:
{dimensions}

Verified Claims & Empirical Evidence:
{"\n".join(claims_context)}
{contradictions_context}

CRITICAL GROUNDING DIRECTIVES:
1. GROUND ALL ASSERTIONS IN EVIDENCE: Every substantive factual statement MUST be grounded in the verified claims above.
2. DO NOT HALLUCINATE OR SPECULATE: Never invent fictional team names (e.g. "Team Alpha", "Team Bravo"), fictional players, tournament scores, model architectures, parameters, or legal directives.
3. EXPLICIT GAP REPORTING: If empirical data was NOT found for a specific dimension or sub-question, explicitly write that data was not available in retrieved sources rather than inventing placeholder facts.
4. CITATION FORMAT: Cite evidence inline using the exact Evidence ID provided above, for example: `[Evidence: {claims_context[0].split()[1] if claims_context else 'evi_1'}]`.
5. TOPIC-SPECIFIC STRUCTURE: Group findings into 2-5 thematic sections whose titles directly match the subject matter (e.g. tournament format, qualified teams, prize pool, winners for Esports; architecture, training, distillation, benchmarks for AI; regulations, scope, obligations for Legal).
6. FORBIDDEN BOILERPLATE: Do NOT use generic academic filler phrases like "Core Epistemic Invariant", "Primary Empirical Baseline", "Methodology Boundary Analysis", "Cross-Domain Comparative Limits", or "Strategic Directives". Use clear, professional, direct analysis.
"""
        result = await llm_service.ainvoke_structured(
            messages=prompt,
            schema=ResearchSynthesisOutput,
            role=ModelRole.PRIMARY,
            temperature=0.1,
        )

        parsed = result.parsed

        await event_repository.create_event(
            run_id=run_id,
            event_type="SYNTHESIS_COMPLETED",
            message=f"Synthesized research into {len(parsed.sections)} sections",
            agent_name="SynthesisAgent",
            payload={"section_count": len(parsed.sections)},
        )

        return parsed


synthesis_agent = ResearchSynthesisAgent()
