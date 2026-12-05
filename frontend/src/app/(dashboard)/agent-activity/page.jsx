"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { analyticsService } from "../../../services/analyticsService";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";

const ACTIVE_RUN_STATUSES = new Set([
  "QUEUED",
  "PLANNING",
  "RUNNING",
  "VERIFYING",
  "SYNTHESIZING",
  "WAITING_FOR_APPROVAL",
  "REQUIRES_INPUT",
]);

function isActiveStatus(status) {
  return ACTIVE_RUN_STATUSES.has(status);
}

function formatDurationMs(ms) {
  if (!ms || ms <= 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function formatShortAvgDuration(ms) {
  if (!ms || ms <= 0) return "—";
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

function getStatusPillClass(status) {
  if (status === "COMPLETED") return "bg-neutral-100 text-neutral-700";
  if (status === "FAILED" || status === "CANCELLED") return "bg-rose-50 text-rose-700";
  if (status === "WAITING_FOR_APPROVAL" || status === "REQUIRES_INPUT" || status === "PAUSED") {
    return "bg-amber-50 text-amber-700";
  }
  if (isActiveStatus(status)) return "bg-emerald-50 text-emerald-700";
  return "bg-neutral-100 text-neutral-600";
}

function resolveRunModelSummary(run, workspaceModels) {
  const routing = run?.modelRouting || workspaceModels || {};
  return routing.synthesizerModel || routing.verifierModel || "openai/gpt-oss-120b";
}

function computeTopologyNodeStates(run) {
  const seenNodes = new Set();
  for (const ev of run?.events || []) {
    if (ev.agentName) seenNodes.add(ev.agentName);
    if (ev.payload?.node) seenNodes.add(ev.payload.node);
  }

  const tasks = run?.tasks || [];
  const taskByPriority = {};
  for (const t of tasks) {
    taskByPriority[t.priority] = t.status;
  }

  const runCompleted = run?.status === "COMPLETED";
  const runFailed = run?.status === "FAILED";

  const stageState = (nodeKeys, priority) => {
    const taskStatus = taskByPriority[priority];
    if (taskStatus === "FAILED" || (runFailed && taskStatus === "RUNNING")) {
      return "failed";
    }
    if (taskStatus === "RUNNING" && !runCompleted) {
      return "active";
    }
    if (runCompleted || taskStatus === "COMPLETED" || nodeKeys.some((k) => seenNodes.has(k))) {
      return "completed";
    }
    return "pending";
  };

  return {
    planner: stageState(["intake", "planner", "plan_approval_gate"], 1),
    coordinator: stageState(["coordinator"], 1),
    web_research: stageState(["web_research"], 2),
    document_research: stageState(["document_research"], 2),
    extraction: stageState(["source_extraction", "evidence_extraction"], 2),
    verifier: stageState(["verification", "contradiction", "coverage", "gap_analysis"], 3),
    synthesizer: stageState(
      ["synthesis", "citation_validation", "report_generation", "quality_review"],
      4
    ),
  };
}

function nodeColors(state) {
  if (state === "active") return { stroke: "#34d399", badge: "#34d399", label: "ACTIVE" };
  if (state === "completed") return { stroke: "#83f0fd", badge: "#83f0fd", label: "DONE" };
  if (state === "failed") return { stroke: "#f87171", badge: "#f87171", label: "FAILED" };
  return { stroke: "#52525b", badge: "#71717a", label: "IDLE" };
}

function TopologyNode({ x, y, r = 34, title, subtitle, state }) {
  const colors = nodeColors(state);
  return (
    <g transform={`translate(${x}, ${y})`}>
      <circle cx="0" cy="0" r={r} fill="#1b1c20" stroke={colors.stroke} strokeWidth="2" />
      <text x="0" y="-2" fill="#ffffff" fontSize="10.5" fontWeight="600" textAnchor="middle">
        {title}
      </text>
      <text x="0" y="12" fill={colors.badge} fontSize="8.5" textAnchor="middle">
        {subtitle || colors.label}
      </text>
    </g>
  );
}

export default function AgentActivityPage() {
  const { currentWorkspace } = useWorkspace();

  const [selectedRunId, setSelectedRunId] = useState(null);
  const [viewMode, setViewMode] = useState("traces"); // traces | swarm
  const [searchFilter, setSearchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL"); // ALL | ACTIVE | COMPLETED | FAILED

  const [telemetry, setTelemetry] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const loadTelemetry = useCallback(
    async (isBackground = false) => {
      try {
        if (!isBackground) {
          setRefreshing(true);
        }
        const data = await analyticsService.getActivity(currentWorkspace?.id);
        setTelemetry(data);
        setError(null);
        setSelectedRunId((prev) => {
          const runs = data?.runs || [];
          if (prev && runs.some((r) => r.id === prev)) return prev;
          return runs[0]?.id || null;
        });
      } catch (err) {
        setError(err?.message || "Failed to load live agent telemetry");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [currentWorkspace?.id]
  );

  useEffect(() => {
    loadTelemetry(false);
  }, [loadTelemetry]);

  const activeRunsCount = telemetry?.summary?.activeRuns || 0;

  useEffect(() => {
    if (activeRunsCount <= 0) return undefined;
    const timer = setInterval(() => {
      loadTelemetry(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [activeRunsCount, loadTelemetry]);

  const summary = telemetry?.summary || {
    totalExecutions: 0,
    executionsLast24h: 0,
    totalRuns: 0,
    activeRuns: 0,
    completedRuns: 0,
    failedRuns: 0,
    totalTasks: 0,
    completedTasks: 0,
    runningTasks: 0,
    taskSuccessRate: 0,
    avgDurationMs: 0,
  };

  const runs = useMemo(() => telemetry?.runs || [], [telemetry?.runs]);
  const workspaceModels = telemetry?.workspaceModels || null;

  const filteredRuns = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return runs.filter((run) => {
      if (statusFilter === "ACTIVE" && !isActiveStatus(run.status)) return false;
      if (statusFilter === "COMPLETED" && run.status !== "COMPLETED") return false;
      if (statusFilter === "FAILED" && run.status !== "FAILED") return false;

      if (!q) return true;
      const inQuestion = (run.question || "").toLowerCase().includes(q);
      const inId = (run.id || "").toLowerCase().includes(q);
      const inProject = (run.project?.title || "").toLowerCase().includes(q);
      const inAgent = (run.activeAgentName || "").toLowerCase().includes(q);
      const inEvents = (run.events || []).some(
        (ev) =>
          (ev.agentName || "").toLowerCase().includes(q) ||
          (ev.message || "").toLowerCase().includes(q)
      );
      return inQuestion || inId || inProject || inAgent || inEvents;
    });
  }, [runs, searchFilter, statusFilter]);

  const activeRun =
    filteredRuns.find((r) => r.id === selectedRunId) ||
    runs.find((r) => r.id === selectedRunId) ||
    filteredRuns[0] ||
    runs[0] ||
    null;

  const topologyStates = useMemo(
    () => (activeRun ? computeTopologyNodeStates(activeRun) : computeTopologyNodeStates(null)),
    [activeRun]
  );

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Agent Operations & Telemetry
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Live pipeline traces, task progression, and multi-agent telemetry across workspace research runs.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => loadTelemetry(false)}
            disabled={refreshing}
            className="px-3.5 py-1.5 rounded-xl border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 transition-all disabled:opacity-50"
          >
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>

          <div className="flex bg-neutral-100 p-1 rounded-xl border border-neutral-200">
            <button
              onClick={() => setViewMode("traces")}
              className={`px-3.5 py-1 rounded-lg text-xs font-medium transition-all ${
                viewMode === "traces"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              Execution Traces
            </button>
            <button
              onClick={() => setViewMode("swarm")}
              className={`px-3.5 py-1 rounded-lg text-xs font-medium transition-all ${
                viewMode === "swarm"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              Swarm Topology
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between">
          <span>{error}</span>
          <button
            onClick={() => loadTelemetry(false)}
            className="underline font-medium hover:text-rose-900"
          >
            Retry
          </button>
        </div>
      )}

      {/* 4 Live Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Agent Events Logged
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {summary.totalExecutions.toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-emerald-600">
              +{summary.executionsLast24h.toLocaleString()} 24h
            </span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">
            Across {summary.totalRuns.toLocaleString()} workspace runs
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Active Runs & Stages
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {summary.activeRuns}
            </span>
            <span
              className={`text-xs font-semibold ${
                summary.activeRuns > 0 ? "text-emerald-600" : "text-neutral-500"
              }`}
            >
              {summary.activeRuns > 0 ? "Online" : "Idle"}
            </span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">
            {summary.runningTasks} running pipeline stages
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Task Completion Ratio
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {summary.taskSuccessRate}%
            </span>
            <span className="text-xs font-semibold text-[#006972]">Pipeline</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">
            {summary.completedTasks.toLocaleString()} of {summary.totalTasks.toLocaleString()} tasks completed
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Average Runtime
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {formatShortAvgDuration(summary.avgDurationMs)}
            </span>
            <span className="text-xs font-semibold text-neutral-600">Per run</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">
            {summary.completedRuns} completed · {summary.failedRuns} failed
          </span>
        </div>
      </div>

      {loading ? (
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-12 text-center text-sm text-neutral-500">
          Loading live agent activity...
        </div>
      ) : runs.length === 0 ? (
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-12 text-center flex flex-col items-center gap-3">
          <p className="text-sm text-neutral-700 font-medium">
            No research executions recorded in this workspace yet.
          </p>
          <p className="text-xs text-neutral-500 max-w-md">
            Start a research run to see live LangGraph agent stages, tool calls, and verification traces here.
          </p>
          <Link
            href="/research/new"
            className="mt-2 px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition-colors"
          >
            Start New Research
          </Link>
        </div>
      ) : viewMode === "traces" ? (
        /* Traces Viewport */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Table (7 cols) */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-neutral-200/70 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] overflow-hidden">
            <div className="p-4 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="Filter runs, agents, or events..."
                  className="px-3.5 py-1.5 bg-neutral-50 rounded-lg text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972] border border-neutral-200 w-60"
                />
                <div className="flex items-center gap-1 bg-neutral-100 p-0.5 rounded-lg">
                  {["ALL", "ACTIVE", "COMPLETED", "FAILED"].map((st) => (
                    <button
                      key={st}
                      onClick={() => setStatusFilter(st)}
                      className={`px-2 py-1 rounded-md text-[10px] font-mono-meta uppercase transition-colors ${
                        statusFilter === st
                          ? "bg-white text-neutral-900 shadow-sm font-semibold"
                          : "text-neutral-500 hover:text-neutral-800"
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
              <span className="text-xs font-mono-meta text-neutral-400">
                {filteredRuns.length} {filteredRuns.length === 1 ? "Run" : "Runs"}
              </span>
            </div>

            {filteredRuns.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                No matching runs for your filter.
              </div>
            ) : (
              <div className="divide-y divide-neutral-100">
                {filteredRuns.map((run) => {
                  const isSelected = activeRun && run.id === activeRun.id;
                  const active = isActiveStatus(run.status);
                  return (
                    <div
                      key={run.id}
                      onClick={() => setSelectedRunId(run.id)}
                      className={`p-5 cursor-pointer transition-all flex flex-col gap-2 ${
                        isSelected ? "bg-neutral-50" : "hover:bg-neutral-50/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              active
                                ? "bg-emerald-500 animate-pulse"
                                : run.status === "FAILED"
                                ? "bg-rose-500"
                                : "bg-neutral-400"
                            }`}
                          />
                          <span className="text-sm font-semibold text-neutral-900 truncate">
                            {run.activeAgentName}
                          </span>
                          <span className="text-xs text-neutral-400 font-mono-meta truncate">
                            · {run.project?.title || "Workspace Run"}
                          </span>
                        </div>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-meta font-semibold uppercase shrink-0 ${getStatusPillClass(
                            run.status
                          )}`}
                        >
                          {run.status}
                        </span>
                      </div>

                      <p className="text-xs text-neutral-700 leading-relaxed font-normal pl-4 line-clamp-2">
                        &ldquo;{run.question}&rdquo;
                      </p>

                      {run.latestMessage && (
                        <p className="text-[11px] text-neutral-500 pl-4 truncate font-light">
                          {run.latestMessage}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pl-4 pt-1 text-[11px] text-neutral-400 font-mono-meta">
                        <span>Model: {resolveRunModelSummary(run, workspaceModels)}</span>
                        <span>
                          {run.counts?.events || 0} events · {run.counts?.sources || 0} sources ·{" "}
                          {formatDurationMs(run.durationMs)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Inspector (5 cols) */}
          {activeRun && (
            <div className="lg:col-span-5 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5 sticky top-24">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-neutral-100">
                <div className="min-w-0">
                  <h3 className="font-title-sm text-base font-semibold text-neutral-900 line-clamp-2">
                    {activeRun.question}
                  </h3>
                  <span className="text-xs text-neutral-400 font-mono-meta block mt-1">
                    #{activeRun.id.slice(0, 12)} · {formatResearchTimestamp(activeRun.createdAt)}
                  </span>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-[10px] font-mono-meta uppercase font-semibold shrink-0 ${getStatusPillClass(
                    activeRun.status
                  )}`}
                >
                  {activeRun.status}
                </span>
              </div>

              <div className="flex items-center justify-between text-xs bg-neutral-50 px-3.5 py-2.5 rounded-xl">
                <span className="text-neutral-500 font-mono-meta">
                  Depth: <strong className="text-neutral-800 uppercase">{activeRun.depth}</strong> ·{" "}
                  {activeRun.counts?.claims || 0} claims
                </span>
                <Link
                  href={`/research/${activeRun.id}`}
                  className="text-[#006972] font-semibold hover:underline"
                >
                  Open Run →
                </Link>
              </div>

              {/* Pipeline Tasks */}
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                  Agent Pipeline Stages
                </span>
                {activeRun.tasks?.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {activeRun.tasks.map((task) => (
                      <div
                        key={task.id}
                        className="p-3 rounded-xl border border-neutral-200/80 text-xs flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-neutral-900 truncate">
                            {task.assignedAgent || "Pipeline Agent"}
                          </div>
                          <div className="text-[11px] text-neutral-500 truncate">{task.title}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-mono-meta font-semibold uppercase shrink-0 ${getStatusPillClass(
                            task.status
                          )}`}
                        >
                          {task.status}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-neutral-50 text-xs text-neutral-500">
                    No stage tasks recorded for this run.
                  </div>
                )}
              </div>

              {/* Recent Agent Events */}
              <div className="flex flex-col gap-2 pt-2 border-t border-neutral-100">
                <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                  Recent Execution Events ({activeRun.events?.length || 0})
                </span>
                {activeRun.events?.length > 0 ? (
                  <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
                    {activeRun.events.slice(0, 12).map((ev) => (
                      <div
                        key={ev.id}
                        className="p-2.5 rounded-lg bg-neutral-50 text-xs flex flex-col gap-1"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono-meta text-[10px]">
                          <span className="text-[#006972] font-semibold">
                            {ev.agentName || ev.eventType}
                          </span>
                          <span className="text-neutral-400">#{ev.sequence}</span>
                        </div>
                        <span className="text-neutral-700 leading-snug">{ev.message}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-neutral-50 text-xs text-neutral-500">
                    No execution events logged yet.
                  </div>
                )}
              </div>

              {/* MCP Tool Calls */}
              <div className="flex flex-col gap-2 pt-2 border-t border-neutral-100">
                <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                  MCP Tool Calls ({activeRun.toolCalls?.length || 0})
                </span>
                {activeRun.toolCalls?.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {activeRun.toolCalls.slice(0, 6).map((t) => (
                      <div
                        key={t.id}
                        className="p-2.5 rounded-lg bg-neutral-50 text-xs flex justify-between items-center font-mono-code gap-2"
                      >
                        <span className="truncate text-neutral-800">
                          {t.serverName} · {t.toolName}
                        </span>
                        <span className="text-[#006972] shrink-0 text-[11px] font-medium">
                          {t.durationMs != null ? `${t.durationMs}ms` : t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-neutral-50 text-[11px] text-neutral-500">
                    No external MCP tool calls recorded on this run (built-in search & extraction used).
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Live LangGraph Swarm Topology View */
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-100">
            <div>
              <span className="text-sm font-semibold text-neutral-900 block">
                LangGraph Multi-Agent Pipeline Topology
              </span>
              <span className="text-xs text-neutral-500">
                Showing live stage states for:{" "}
                <strong className="text-neutral-800">
                  {activeRun ? activeRun.question.slice(0, 80) : "Selected run"}
                </strong>
              </span>
            </div>

            <div className="flex items-center gap-3">
              <select
                value={activeRun?.id || ""}
                onChange={(e) => setSelectedRunId(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-800 max-w-xs"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    [{r.status}] {r.question.slice(0, 48)}
                  </option>
                ))}
              </select>
              <span className="text-xs font-mono-meta text-emerald-600">
                {activeRun?.status || "IDLE"}
              </span>
            </div>
          </div>

          <div className="w-full h-[460px] bg-[#121316] rounded-xl overflow-hidden flex items-center justify-center p-4">
            <svg className="w-full h-full" viewBox="0 0 920 400" fill="none">
              {/* Edges matching research_workflow.py */}
              <line x1="110" y1="200" x2="245" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="245" y1="200" x2="395" y2="115" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="245" y1="200" x2="395" y2="285" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="395" y1="115" x2="545" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="395" y1="285" x2="545" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="545" y1="200" x2="685" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              <line x1="685" y1="200" x2="820" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.45" />
              {/* Gap-analysis feedback loop edge back to web_research */}
              <path
                d="M 685 162 Q 540 35 395 78"
                stroke="#83f0fd"
                strokeWidth="1.5"
                strokeDasharray="4 4"
                strokeOpacity="0.35"
                fill="none"
              />

              <TopologyNode x={110} y={200} r={34} title="Planner" state={topologyStates.planner} />
              <TopologyNode x={245} y={200} r={34} title="Coordinator" state={topologyStates.coordinator} />
              <TopologyNode x={395} y={115} r={34} title="WebSearch" state={topologyStates.web_research} />
              <TopologyNode x={395} y={285} r={34} title="DocRAG" state={topologyStates.document_research} />
              <TopologyNode x={545} y={200} r={36} title="Extractor" state={topologyStates.extraction} />
              <TopologyNode x={685} y={200} r={36} title="Verifier" state={topologyStates.verifier} />
              <TopologyNode x={820} y={200} r={36} title="Synthesizer" state={topologyStates.synthesizer} />
            </svg>
          </div>

          <div className="flex items-center gap-6 text-[11px] font-mono-meta text-neutral-500">
            <span className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#83f0fd]" /> Completed
            </span>
            <span className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#34d399]" /> Active
            </span>
            <span className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#f87171]" /> Failed
            </span>
            <span className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#71717a]" /> Pending
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
