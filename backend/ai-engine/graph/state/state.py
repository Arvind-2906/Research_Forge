"""ResearchForge AI Engine - Centralized LangGraph State Definition.

Typed state schema coordinating all agents throughout the research lifecycle.
Uses operator.add reducers for concurrency-safe parallel node branch updates.
"""

import operator
from typing import TypedDict, Annotated, Optional, Dict, Any, List


def take_last(left: Any, right: Any) -> Any:
    """Reducer that accepts the latest non-null update in parallel branches."""
    return right if right is not None else left


def merge_str_lists(left: Optional[List[str]], right: Optional[List[str]]) -> List[str]:
    """Reducer that merges lists of strings preserving uniqueness."""
    res = list(left) if left else []
    for item in (right or []):
        if item not in res:
            res.append(item)
    return res


def merge_dicts(left: Optional[Dict[str, Any]], right: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Reducer that merges dictionaries."""
    res = dict(left) if left else {}
    if right:
        res.update(right)
    return res


def merge_claims_list(left: Optional[List[Dict[str, Any]]], right: Optional[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    """Merges claim lists, updating existing claims by claim_id and appending new ones."""
    if not left:
        return list(right or [])
    if not right:
        return list(left)
    claims_dict = {c.get("claim_id"): dict(c) for c in left if c.get("claim_id")}
    for c in right:
        cid = c.get("claim_id")
        if cid and cid in claims_dict:
            claims_dict[cid].update(c)
        elif cid:
            claims_dict[cid] = dict(c)
        else:
            claims_dict[f"anon_{len(claims_dict)}"] = dict(c)
    return list(claims_dict.values())


class ResearchState(TypedDict, total=False):
    """Central state passed across all LangGraph nodes."""

    # Context identifiers
    run_id: str
    user_id: Optional[str]
    workspace_id: Optional[str]
    project_id: Optional[str]

    # Core user query and specification
    research_query: str
    research_specification: Optional[Dict[str, Any]]

    # Plan and tasks
    research_plan: Optional[Dict[str, Any]]
    tasks: List[Dict[str, Any]]
    task_dependencies: Dict[str, Any]
    plan_approved: bool
    requires_approval: bool

    # Agent coordination (concurrency-safe reducers for parallel branch fan-in)
    active_agents: Annotated[List[str], merge_str_lists]
    agent_results: Annotated[Dict[str, Any], merge_dicts]
    current_phase: Annotated[str, take_last]
    current_status: Annotated[str, take_last]

    # Information gathering (accumulated via operator.add reducer)
    search_queries: Annotated[List[str], operator.add]
    follow_up_queries: Annotated[List[str], take_last]
    discovered_sources: Annotated[List[Dict[str, Any]], operator.add]
    extracted_sources: Annotated[List[Dict[str, Any]], operator.add]
    source_chunks: Annotated[List[Dict[str, Any]], operator.add]

    # Evidence and verification
    claims: Annotated[List[Dict[str, Any]], merge_claims_list]
    evidence: Annotated[List[Dict[str, Any]], operator.add]
    verification_results: Annotated[List[Dict[str, Any]], take_last]
    contradictions: Annotated[List[Dict[str, Any]], take_last]
    contradiction_gate: str
    contradiction_approved: Annotated[bool, take_last]
    contradiction_resolution_notes: Annotated[Optional[str], take_last]
    research_gaps: Annotated[List[str], take_last]
    coverage_assessment: Annotated[Optional[Dict[str, Any]], take_last]

    # Control loops and budget limits
    research_iterations: Annotated[int, take_last]
    max_iterations: int
    research_depth: str
    max_queries: int
    max_extract: int
    max_diagrams: int
    needs_follow_up: Annotated[bool, take_last]
    is_paused: bool
    is_cancelled: bool

    # Synthesis, citation validation, and reporting
    synthesis: Annotated[Optional[Dict[str, Any]], take_last]
    citations: Annotated[List[Dict[str, Any]], take_last]
    report: Annotated[Optional[Dict[str, Any]], take_last]
    quality_review: Annotated[Optional[Dict[str, Any]], take_last]

    # Diagnostics and errors
    errors: Annotated[List[str], operator.add]
    execution_metadata: Dict[str, Any]

