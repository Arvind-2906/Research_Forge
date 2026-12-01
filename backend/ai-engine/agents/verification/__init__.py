"""ResearchForge AI Engine - Verification Agents Package.
"""

from agents.verification.verification_agent import verification_agent, VerificationAgent, VerificationOutput, ClaimVerificationItem
from agents.verification.contradiction_agent import contradiction_agent, ContradictionAgent, ContradictionOutput, ContradictionItem
from agents.verification.gap_analysis_agent import gap_analysis_agent, ResearchGapAnalysisAgent, GapAnalysisOutput
from agents.verification.coverage_agent import coverage_agent, CoverageAgent, CoverageOutput, QuestionCoverageItem

__all__ = [
    "verification_agent",
    "VerificationAgent",
    "VerificationOutput",
    "ClaimVerificationItem",
    "contradiction_agent",
    "ContradictionAgent",
    "ContradictionOutput",
    "ContradictionItem",
    "gap_analysis_agent",
    "ResearchGapAnalysisAgent",
    "GapAnalysisOutput",
    "coverage_agent",
    "CoverageAgent",
    "CoverageOutput",
    "QuestionCoverageItem",
]

