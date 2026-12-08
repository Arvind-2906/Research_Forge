"""ResearchForge AI Engine - Research Run Execution Service.

Coordinates LangGraph execution, thread state checkpoints, pause/resume/cancel lifecycles,
and real-time event emissions (SSE / EventBus).
"""

import asyncio
from typing import Optional, Dict, Any
from fastapi import HTTPException
from langgraph.types import Command

from config.settings import get_settings
from database.repositories import run_repository, event_repository, task_repository
from graph.checkpointer import checkpoint_manager
from graph.graph_builder import graph_builder
from graph.state.state import ResearchState
from schemas.execution import (
    ExecuteRunRequest,
    RunExecutionResponse,
    RunStatusResponse,
    PlanApprovalRequest,
    PlanRejectionRequest,
)
from services.llm_service import llm_service
from services.knowledge_graph_service import knowledge_graph_service
from utils.logger import logger, sanitize_log_text


def _format_safe_run_error(exc: Exception) -> str:
    """Returns a user-safe error summary for persistence/SSE without leaking stack/DB internals."""
    if isinstance(exc, HTTPException):
        detail = str(exc.detail or "Research run failed.")
        return sanitize_log_text(detail)[:300]
    return "Research run failed due to an internal execution error."


NODE_PROGRESS_MAP = {
    "intake": 10,
    "planner": 20,
    "plan_approval_gate": 25,
    "coordinator": 30,
    "web_research": 45,
    "document_research": 50,
    "source_extraction": 65,
    "evidence_extraction": 75,
    "verification": 80,
    "contradiction": 85,
    "contradiction_approval_gate": 86,
    "coverage": 87,
    "gap_analysis": 89,
    "synthesis": 93,
    "citation_validation": 96,
    "report_generation": 98,
    "quality_review": 100,
}


class ExecutionService:
    """Manages LangGraph execution lifecycle, thread checkpoints, and live events."""

    def __init__(self):
        self.settings = get_settings()
        self._active_tasks: Dict[str, asyncio.Task] = {}

    async def execute_run(self, req: ExecuteRunRequest) -> RunExecutionResponse:
        """Initiates research execution for a run and starts the LangGraph workflow."""
        run = await run_repository.get_run(req.run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {req.run_id} not found")

        prev_status = run.get("status", "QUEUED")
        thread_id = run.get("graphThreadId") or f"thread_{req.run_id}"

        # Update run status to RUNNING
        await run_repository.update_status(
            run_id=req.run_id,
            status="RUNNING",
            graph_thread_id=thread_id,
        )

        # Emit run.status_changed
        await event_repository.create_event(
            run_id=req.run_id,
            event_type="run.status_changed",
            message=f"Run status changed from {prev_status} to RUNNING",
            agent_name="Orchestrator",
            payload={"previous_status": prev_status, "new_status": "RUNNING"},
        )

        # Emit run.started event
        await event_repository.create_event(
            run_id=req.run_id,
            event_type="run.started",
            message=f"Research run execution initialized for question: {run.get('question', '')[:60]}",
            agent_name="Orchestrator",
            payload={"thread_id": thread_id, "user_id": req.user_id},
        )

        DEPTH_PROFILES = {
            "shallow": {"max_iterations": 1, "max_queries": 3, "max_extract": 4, "max_diagrams": 1},
            "standard": {"max_iterations": 2, "max_queries": 5, "max_extract": 6, "max_diagrams": 2},
            "deep": {"max_iterations": 2, "max_queries": 8, "max_extract": 8, "max_diagrams": 2},
        }
        config_data = run.get("configuration") or {}
        requires_approval = config_data.get("requires_approval", False)
        raw_depth = str(
            config_data.get("researchDepth")
            or config_data.get("research_depth")
            or (req.config or {}).get("researchDepth")
            or "standard"
        ).strip().lower()
        if raw_depth in ("quick", "shallow"):
            research_depth = "shallow"
        elif raw_depth in ("deep", "comprehensive"):
            research_depth = "deep"
        else:
            research_depth = "standard"
        profile = DEPTH_PROFILES[research_depth]

        raw_max_iter = config_data.get("max_iterations")
        if raw_max_iter is not None:
            try:
                max_iterations = min(2, max(1, int(raw_max_iter)))
            except (TypeError, ValueError):
                max_iterations = profile["max_iterations"]
        else:
            max_iterations = profile["max_iterations"]

        max_queries = max(1, min(12, int(config_data.get("max_queries") or profile["max_queries"])))
        max_extract = max(1, min(12, int(config_data.get("max_extract") or profile["max_extract"])))
        max_diagrams = max(0, min(4, int(config_data.get("max_diagrams") or profile["max_diagrams"])))

        workspace_id = run.get("workspaceId")
        if not workspace_id and req.config:
            workspace_id = req.config.get("workspace_id") or req.config.get("workspaceId")

        model_routing = (
            config_data.get("modelRouting")
            or (req.config or {}).get("modelRouting")
            or {}
        )
        raw_threshold = config_data.get("consensusThreshold") or (req.config or {}).get("consensusThreshold")
        target_confidence = 0.85
        if raw_threshold is not None:
            try:
                val = float(raw_threshold)
                target_confidence = round(val / 100.0 if val > 1.0 else val, 3)
            except (TypeError, ValueError):
                target_confidence = 0.85

        raw_gate = (
            config_data.get("contradictionGate")
            or (req.config or {}).get("contradictionGate")
            or "autonomous"
        )
        contradiction_gate = "human" if str(raw_gate).strip().lower() == "human" else "autonomous"

        # Prepare initial state
        initial_state: ResearchState = {
            "run_id": req.run_id,
            "user_id": req.user_id,
            "workspace_id": workspace_id,
            "project_id": run.get("projectId"),
            "research_query": run.get("question", ""),
            "requires_approval": requires_approval,
            "plan_approved": not requires_approval,
            "research_iterations": 0,
            "max_iterations": max_iterations,
            "research_depth": research_depth,
            "max_queries": max_queries,
            "max_extract": max_extract,
            "max_diagrams": max_diagrams,
            "needs_follow_up": False,
            "is_paused": False,
            "is_cancelled": False,
            "search_queries": [],
            "discovered_sources": [],
            "extracted_sources": [],
            "source_chunks": [],
            "claims": [],
            "evidence": [],
            "verification_results": [],
            "contradictions": [],
            "contradiction_gate": contradiction_gate,
            "contradiction_approved": False,
            "contradiction_resolution_notes": None,
            "research_gaps": [],
            "errors": [],
            "execution_metadata": {
                "model_routing": model_routing,
                "target_confidence": target_confidence,
                "contradiction_gate": contradiction_gate,
                "research_depth": research_depth,
                "max_queries": max_queries,
                "max_extract": max_extract,
                "max_diagrams": max_diagrams,
            },
        }

        # Spawn background LangGraph execution task
        bg_task = asyncio.create_task(
            self._run_graph_lifecycle(
                run_id=req.run_id,
                thread_id=thread_id,
                initial_state=initial_state,
            )
        )
        self._active_tasks[req.run_id] = bg_task

        logger.info(f"[ExecutionService] Initiated run {req.run_id} with thread {thread_id}")

        return RunExecutionResponse(
            success=True,
            run_id=req.run_id,
            message="Research run execution initialized successfully",
            status="RUNNING",
            graph_thread_id=thread_id,
        )

    async def _handle_node_event(self, run_id: str, node_name: str, node_update: Any) -> None:
        """Emits standard agent progress and domain-specific events for a completed node in a single DB batch."""
        if node_name == "__interrupt__" or not isinstance(node_update, dict):
            return
        phase = node_update.get("current_phase", node_name.upper())
        status = node_update.get("current_status", "PROCESSING")
        progress_pct = NODE_PROGRESS_MAP.get(node_name, 50)

        events_batch = [
            {
                "event_type": "agent.completed",
                "message": f"Agent '{node_name}' completed execution step ({phase})",
                "agent_name": node_name,
                "payload": {"node": node_name, "status": status, "phase": phase},
            },
            {
                "event_type": "agent.progress",
                "message": f"Workflow progress: {progress_pct}% (Node: {node_name})",
                "agent_name": node_name,
                "payload": {"progress": progress_pct, "node": node_name, "phase": phase},
            },
        ]

        # Domain-specific events
        if node_name in ("web_research", "document_research"):
            sources = node_update.get("discovered_sources") or []
            chunks = node_update.get("source_chunks") or []
            count = len(sources) or len(chunks)
            if count > 0:
                events_batch.append({
                    "event_type": "source.discovered",
                    "message": f"Discovered {count} research sources via {node_name}",
                    "agent_name": node_name,
                    "payload": {"source_count": count},
                })
        elif node_name == "source_extraction":
            extracted = node_update.get("extracted_sources") or []
            events_batch.append({
                "event_type": "source.extracted",
                "message": f"Extracted content from {len(extracted)} sources",
                "agent_name": node_name,
                "payload": {"extracted_count": len(extracted)},
            })
        elif node_name == "evidence_extraction":
            claims = node_update.get("claims") or []
            evidence = node_update.get("evidence") or []
            events_batch.append({
                "event_type": "evidence.extracted",
                "message": f"Extracted {len(claims)} claims and {len(evidence)} evidence items",
                "agent_name": node_name,
                "payload": {"claim_count": len(claims), "evidence_count": len(evidence)},
            })
        elif node_name == "synthesis":
            events_batch.append({
                "event_type": "report.generating",
                "message": "Synthesizing findings into structured draft sections",
                "agent_name": node_name,
            })
        elif node_name in ("report_generation", "quality_review"):
            report = node_update.get("report") or {}
            events_batch.append({
                "event_type": "report.completed",
                "message": "Final research report generated successfully",
                "agent_name": node_name,
                "payload": {"report_title": report.get("title")},
            })

        await event_repository.create_events_batch(run_id, events_batch)

        # Update stage and tasks as nodes execute
        if node_name == "source_extraction":
            try:
                tasks = await task_repository.get_tasks_for_run(run_id)
                for t in tasks:
                    if t.get("priority") == 2 and t.get("status") != "COMPLETED":
                        await task_repository.update_task_status(t["id"], "COMPLETED")
                    elif t.get("priority") == 3 and t.get("status") == "PENDING":
                        await task_repository.update_task_status(t["id"], "RUNNING")
                await run_repository.update_status(run_id=run_id, status="VERIFYING")
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="run.status_changed",
                    message="Advancing pipeline to Triangulation & Verification stage",
                    agent_name="Orchestrator",
                    payload={"previous_status": "RUNNING", "new_status": "VERIFYING"},
                )
            except Exception as e:
                logger.warning(f"[ExecutionService] Error updating task status for source_extraction: {e}")
        elif node_name == "gap_analysis":
            try:
                is_looping = bool(
                    node_update.get("needs_follow_up")
                    or node_update.get("research_gaps")
                )
                if is_looping:
                    await run_repository.update_status(run_id=run_id, status="RUNNING")
                    await event_repository.create_event(
                        run_id=run_id,
                        event_type="run.status_changed",
                        message="Evidence gap detected — initiating targeted Pass 2 discovery loop",
                        agent_name="Orchestrator",
                        payload={"previous_status": "VERIFYING", "new_status": "RUNNING"},
                    )
                else:
                    tasks = await task_repository.get_tasks_for_run(run_id)
                    for t in tasks:
                        if t.get("priority") == 3 and t.get("status") != "COMPLETED":
                            await task_repository.update_task_status(t["id"], "COMPLETED")
                        elif t.get("priority") == 4 and t.get("status") == "PENDING":
                            await task_repository.update_task_status(t["id"], "RUNNING")
                    await run_repository.update_status(run_id=run_id, status="SYNTHESIZING")
                    await event_repository.create_event(
                        run_id=run_id,
                        event_type="run.status_changed",
                        message="Advancing pipeline to Synthesis & Dossier Authoring stage",
                        agent_name="Orchestrator",
                        payload={"previous_status": "VERIFYING", "new_status": "SYNTHESIZING"},
                    )
            except Exception as e:
                logger.warning(f"[ExecutionService] Error updating task status for gap_analysis: {e}")
        elif node_name in ("report_generation", "quality_review"):
            try:
                tasks = await task_repository.get_tasks_for_run(run_id)
                for t in tasks:
                    if t.get("priority") == 4 and t.get("status") != "COMPLETED":
                        await task_repository.update_task_status(t["id"], "COMPLETED")
            except Exception as e:
                logger.warning(f"[ExecutionService] Error updating task status for reporting: {e}")

    async def _run_graph_lifecycle(
        self,
        run_id: str,
        thread_id: str,
        initial_state: Dict[str, Any],
    ) -> None:
        """Executes the compiled LangGraph workflow asynchronously in the background."""
        logger.info(f"[ExecutionService] Background graph starting for run {run_id}")
        routing = (initial_state.get("execution_metadata") or {}).get("model_routing") or {}
        override_token = llm_service.set_run_overrides({
            "verification_model": routing.get("verifierModel"),
            "extraction_model": routing.get("ingestionModel"),
            "synthesis_model": routing.get("synthesizerModel"),
            "failover_enabled": routing.get("failoverEnabled", True),
        })
        try:
            async with checkpoint_manager.get_checkpointer() as checkpointer:
                compiled_graph = graph_builder.build(checkpointer=checkpointer)
                thread_config = {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}

                async for event in compiled_graph.astream(initial_state, config=thread_config):
                    for node_name, node_update in event.items():
                        await self._handle_node_event(run_id, node_name, node_update)

            # Check if execution finished or is waiting for approval
            run = await run_repository.get_run(run_id)
            if run and run.get("status") not in ("PAUSED", "CANCELLED", "FAILED"):
                prev_status = run.get("status")
                await run_repository.update_status(run_id=run_id, status="COMPLETED")
                try:
                    tasks = await task_repository.get_tasks_for_run(run_id)
                    for t in tasks:
                        if t.get("status") != "COMPLETED":
                            await task_repository.update_task_status(t["id"], "COMPLETED")
                except Exception as e:
                    logger.warning(f"[ExecutionService] Error marking all tasks completed: {e}")
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="run.status_changed",
                    message="Run status changed to COMPLETED",
                    agent_name="Orchestrator",
                    payload={"previous_status": prev_status, "new_status": "COMPLETED"},
                )
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="run.completed",
                    message="Research run workflow completed successfully",
                    agent_name="Orchestrator",
                )
                # Auto-populate workspace Knowledge Graph from verified claims & sources
                ws_id = run.get("workspaceId") or initial_state.get("workspace_id")
                if ws_id:
                    try:
                        kg_res = await knowledge_graph_service.populate_from_run(run_id=run_id, workspace_id=ws_id)
                        await event_repository.create_event(
                            run_id=run_id,
                            event_type="KG_POPULATED",
                            message=f"Updated workspace Knowledge Graph ({kg_res.get('nodes_count', 0)} nodes, {kg_res.get('edges_count', 0)} edges)",
                            agent_name="KnowledgeGraphService",
                            payload=kg_res,
                        )
                    except Exception as kg_err:
                        logger.warning(f"[ExecutionService] Non-fatal KG auto-populate notice for {run_id}: {kg_err}")
                logger.info(f"[ExecutionService] Run {run_id} completed successfully")

        except asyncio.CancelledError:
            logger.info(f"[ExecutionService] Run {run_id} cancelled.")
            await run_repository.update_status(run_id=run_id, status="CANCELLED")
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.status_changed",
                message="Run status changed to CANCELLED",
                agent_name="Orchestrator",
                payload={"new_status": "CANCELLED"},
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.cancelled",
                message="Research run execution was cancelled",
                agent_name="Orchestrator",
                severity="WARNING",
            )
        except Exception as e:
            logger.error(f"[ExecutionService] Error in run {run_id}: {e}", exc_info=True)
            safe_error = _format_safe_run_error(e)
            await run_repository.update_status(
                run_id=run_id,
                status="FAILED",
                error_message=safe_error,
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.status_changed",
                message="Run status changed to FAILED",
                agent_name="Orchestrator",
                severity="ERROR",
                payload={"new_status": "FAILED", "error": safe_error},
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.failed",
                message=f"Research run failed: {safe_error}",
                agent_name="Orchestrator",
                severity="ERROR",
                payload={"error": safe_error},
            )
        finally:
            if override_token is not None:
                llm_service.reset_run_overrides(override_token)
            self._active_tasks.pop(run_id, None)

    async def pause_run(self, run_id: str) -> RunExecutionResponse:
        """Pauses research execution at current checkpoint."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        prev_status = run.get("status")

        # Cancel active execution task if in progress
        task = self._active_tasks.pop(run_id, None)
        if task and not task.done():
            task.cancel()

        await run_repository.update_status(run_id=run_id, status="PAUSED")

        await event_repository.create_event(
            run_id=run_id,
            event_type="run.status_changed",
            message="Run status changed to PAUSED",
            agent_name="Orchestrator",
            payload={"previous_status": prev_status, "new_status": "PAUSED"},
        )
        await event_repository.create_event(
            run_id=run_id,
            event_type="run.paused",
            message="Research run execution paused",
            agent_name="Orchestrator",
        )

        return RunExecutionResponse(
            success=True,
            run_id=run_id,
            message="Research run paused successfully",
            status="PAUSED",
            graph_thread_id=run.get("graphThreadId"),
        )

    async def resume_run(
        self,
        run_id: str,
        resume_input: Optional[Dict[str, Any]] = None,
    ) -> RunExecutionResponse:
        """Resumes research execution from current checkpoint or human interrupt gate."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        prev_status = run.get("status")
        thread_id = run.get("graphThreadId") or f"thread_{run_id}"
        await run_repository.update_status(run_id=run_id, status="RUNNING")

        await event_repository.create_event(
            run_id=run_id,
            event_type="run.status_changed",
            message="Run status changed to RUNNING",
            agent_name="Orchestrator",
            payload={"previous_status": prev_status, "new_status": "RUNNING"},
        )
        await event_repository.create_event(
            run_id=run_id,
            event_type="run.resumed",
            message="Research run execution resumed",
            agent_name="Orchestrator",
            payload=resume_input or None,
        )

        # Resume background graph
        bg_task = asyncio.create_task(
            self._resume_graph_lifecycle(
                run_id=run_id,
                thread_id=thread_id,
                resume_input=resume_input,
            )
        )
        self._active_tasks[run_id] = bg_task

        return RunExecutionResponse(
            success=True,
            run_id=run_id,
            message="Research run resumed successfully",
            status="RUNNING",
            graph_thread_id=thread_id,
        )

    async def _resume_graph_lifecycle(
        self,
        run_id: str,
        thread_id: str,
        resume_input: Optional[Any] = None,
    ) -> None:
        """Resumes an interrupted or paused graph from checkpoint."""
        logger.info(f"[ExecutionService] Resuming graph for run {run_id}")
        override_token = None
        try:
            run_meta = await run_repository.get_run(run_id)
            routing = ((run_meta or {}).get("configuration") or {}).get("modelRouting") or {}
            override_token = llm_service.set_run_overrides({
                "verification_model": routing.get("verifierModel"),
                "extraction_model": routing.get("ingestionModel"),
                "synthesis_model": routing.get("synthesizerModel"),
                "failover_enabled": routing.get("failoverEnabled", True),
            })
            async with checkpoint_manager.get_checkpointer() as checkpointer:
                compiled_graph = graph_builder.build(checkpointer=checkpointer)
                thread_config = {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}

                effective_resume = resume_input
                if effective_resume is None:
                    try:
                        state_snapshot = await compiled_graph.aget_state(thread_config)
                        tasks = getattr(state_snapshot, "tasks", ()) or ()
                        if any(getattr(t, "interrupts", None) for t in tasks):
                            effective_resume = {"approved": True}
                    except Exception:
                        pass

                stream_input = Command(resume=effective_resume) if effective_resume is not None else None

                async for event in compiled_graph.astream(stream_input, config=thread_config):
                    for node_name, node_update in event.items():
                        await self._handle_node_event(run_id, node_name, node_update)

            # Check completion
            run = await run_repository.get_run(run_id)
            if run and run.get("status") not in ("PAUSED", "CANCELLED", "FAILED"):
                prev_status = run.get("status")
                await run_repository.update_status(run_id=run_id, status="COMPLETED")
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="run.status_changed",
                    message="Run status changed to COMPLETED",
                    agent_name="Orchestrator",
                    payload={"previous_status": prev_status, "new_status": "COMPLETED"},
                )
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="run.completed",
                    message="Research run workflow completed successfully",
                    agent_name="Orchestrator",
                )
                ws_id = run.get("workspaceId")
                if ws_id:
                    try:
                        kg_res = await knowledge_graph_service.populate_from_run(run_id=run_id, workspace_id=ws_id)
                        await event_repository.create_event(
                            run_id=run_id,
                            event_type="KG_POPULATED",
                            message=f"Updated workspace Knowledge Graph ({kg_res.get('nodes_count', 0)} nodes, {kg_res.get('edges_count', 0)} edges)",
                            agent_name="KnowledgeGraphService",
                            payload=kg_res,
                        )
                    except Exception as kg_err:
                        logger.warning(f"[ExecutionService] Non-fatal KG auto-populate notice for {run_id}: {kg_err}")

        except asyncio.CancelledError:
            logger.info(f"[ExecutionService] Resumed run {run_id} cancelled.")
            await run_repository.update_status(run_id=run_id, status="CANCELLED")
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.status_changed",
                message="Run status changed to CANCELLED",
                agent_name="Orchestrator",
                payload={"new_status": "CANCELLED"},
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.cancelled",
                message="Research run execution was cancelled",
                agent_name="Orchestrator",
                severity="WARNING",
            )
        except Exception as e:
            logger.error(f"[ExecutionService] Resumed run {run_id} error: {e}", exc_info=True)
            safe_error = _format_safe_run_error(e)
            await run_repository.update_status(
                run_id=run_id,
                status="FAILED",
                error_message=safe_error,
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.status_changed",
                message="Run status changed to FAILED",
                agent_name="Orchestrator",
                severity="ERROR",
                payload={"new_status": "FAILED", "error": safe_error},
            )
            await event_repository.create_event(
                run_id=run_id,
                event_type="run.failed",
                message=f"Research run failed: {safe_error}",
                agent_name="Orchestrator",
                severity="ERROR",
                payload={"error": safe_error},
            )
        finally:
            if override_token is not None:
                llm_service.reset_run_overrides(override_token)
            self._active_tasks.pop(run_id, None)

    async def cancel_run(self, run_id: str) -> RunExecutionResponse:
        """Cancels research execution."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        prev_status = run.get("status")

        # Cancel any active in-memory task
        task = self._active_tasks.pop(run_id, None)
        if task and not task.done():
            task.cancel()

        await run_repository.update_status(run_id=run_id, status="CANCELLED")

        await event_repository.create_event(
            run_id=run_id,
            event_type="run.status_changed",
            message="Run status changed to CANCELLED",
            agent_name="Orchestrator",
            payload={"previous_status": prev_status, "new_status": "CANCELLED"},
        )
        await event_repository.create_event(
            run_id=run_id,
            event_type="run.cancelled",
            message="Research run execution cancelled",
            agent_name="Orchestrator",
            severity="WARNING",
        )

        return RunExecutionResponse(
            success=True,
            run_id=run_id,
            message="Research run cancelled successfully",
            status="CANCELLED",
            graph_thread_id=run.get("graphThreadId"),
        )

    async def retry_run(self, run_id: str) -> RunExecutionResponse:
        """Retries a failed or cancelled research run."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        thread_id = f"thread_{run_id}"
        await run_repository.update_status(
            run_id=run_id,
            status="RUNNING",
            graph_thread_id=thread_id,
        )

        await event_repository.create_event(
            run_id=run_id,
            event_type="run.retry",
            message="Research run execution retry initiated",
            agent_name="Orchestrator",
        )

        return await self.execute_run(
            ExecuteRunRequest(
                run_id=run_id,
                user_id=run.get("requestedById"),
            )
        )

    async def approve_plan(self, run_id: str, req: PlanApprovalRequest) -> RunExecutionResponse:
        """Approves plan and advances run state from approval gate."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        thread_id = run.get("graphThreadId") or f"thread_{run_id}"

        await event_repository.create_event(
            run_id=run_id,
            event_type="plan.approved",
            message=f"Research plan approved by {req.approved_by}",
            agent_name="Orchestrator",
            payload={"plan_id": req.plan_id, "approved_by": req.approved_by},
        )

        # Resume the interrupted workflow with approval Command
        bg_task = asyncio.create_task(
            self._resume_graph_lifecycle(
                run_id=run_id,
                thread_id=thread_id,
                resume_input={"approved": True},
            )
        )
        self._active_tasks[run_id] = bg_task

        return RunExecutionResponse(
            success=True,
            run_id=run_id,
            message="Plan approval processed and execution resumed",
            status="RUNNING",
            graph_thread_id=thread_id,
        )

    async def reject_plan(self, run_id: str, req: PlanRejectionRequest) -> RunExecutionResponse:
        """Rejects plan and stops run state."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        task = self._active_tasks.pop(run_id, None)
        if task and not task.done():
            task.cancel()

        await run_repository.update_status(run_id=run_id, status="CANCELLED")

        await event_repository.create_event(
            run_id=run_id,
            event_type="run.status_changed",
            message="Run status changed to CANCELLED",
            agent_name="Orchestrator",
            payload={"new_status": "CANCELLED"},
        )
        await event_repository.create_event(
            run_id=run_id,
            event_type="plan.rejected",
            message=f"Research plan rejected: {req.reason or 'No reason provided'}",
            agent_name="Orchestrator",
            severity="WARNING",
            payload={"plan_id": req.plan_id, "reason": req.reason},
        )

        return RunExecutionResponse(
            success=True,
            run_id=run_id,
            message="Plan rejection processed successfully",
            status="CANCELLED",
            graph_thread_id=run.get("graphThreadId"),
        )

    async def get_status(self, run_id: str) -> RunStatusResponse:
        """Gets run status and checks whether checkpoint exists in Postgres."""
        run = await run_repository.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail=f"ResearchRun {run_id} not found")

        thread_id = run.get("graphThreadId")
        checkpoint_found = False

        if thread_id:
            try:
                async with checkpoint_manager.get_checkpointer() as checkpointer:
                    config = {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}
                    checkpoint = await checkpointer.aget(config)
                    checkpoint_found = checkpoint is not None
            except Exception as e:
                logger.warning(f"[ExecutionService] Checkpoint inspection error: {e}")

        return RunStatusResponse(
            run_id=run["id"],
            status=run["status"],
            graph_thread_id=thread_id,
            checkpoint_found=checkpoint_found,
            total_tokens=run.get("totalTokens", 0),
            question=run.get("question"),
            error_message=run.get("errorMessage"),
        )


# Global execution service instance
execution_service = ExecutionService()
