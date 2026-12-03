"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { researchService } from "../../../services/researchService";
import { analyticsService } from "../../../services/analyticsService";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";

export default function DashboardPage() {
  const router = useRouter();
  const { currentWorkspace } = useWorkspace();

  const [queryInput, setQueryInput] = useState("");
  const [selectedMode, setSelectedMode] = useState("Deep Research");
  const [runs, setRuns] = useState([]);
  const [activeRun, setActiveRun] = useState(null);
  const [overview, setOverview] = useState(null);

  const modes = [
    { label: "Deep Research", icon: "✦" },
    { label: "Market Intelligence", icon: "trending_up" },
    { label: "Patents & Precedents", icon: "psychology" },
    { label: "Literature Synthesis", icon: "menu_book" },
  ];

  useEffect(() => {
    async function loadDashboardData() {
      try {
        const [runsRes, analyticsRes] = await Promise.allSettled([
          researchService.listRuns({ limit: 8, workspaceId: currentWorkspace?.id }),
          analyticsService.getOverview(currentWorkspace?.id),
        ]);

        let fetchedRuns = [];
        if (runsRes.status === "fulfilled") {
          const list = runsRes.value?.data || runsRes.value?.items || [];
          fetchedRuns = Array.isArray(list) ? list : [];
        }

        // Clean up stale local runs that don't exist on backend
        if (typeof window !== "undefined") {
          try {
            const localRuns = JSON.parse(localStorage.getItem("rf_runs") || "[]");
            const backendIds = new Set(fetchedRuns.map((r) => r.id));
            const cleaned = localRuns.filter((lr) => backendIds.has(lr.id));
            localStorage.setItem("rf_runs", JSON.stringify(cleaned));
          } catch {}
        }

        if (fetchedRuns.length > 0) {
          const mapped = fetchedRuns.map((r) => ({
            ...r,
            title: r.question || r.title || `Research Run #${r.id.slice(0, 8)}`,
          }));
          setRuns(mapped);
          const running = mapped.find(
            (r) => r.status === "RUNNING" || r.status === "VERIFYING" || r.status === "PLANNING"
          );
          setActiveRun(running || mapped[0] || null);
        } else {
          setRuns([]);
          setActiveRun(null);
        }

        if (analyticsRes.status === "fulfilled" && analyticsRes.value) {
          setOverview(analyticsRes.value);
        }
      } catch (err) {
        console.warn("Dashboard data fetch:", err);
      }
    }

    loadDashboardData();
  }, [currentWorkspace?.id]);

  const handleQuerySubmit = (e) => {
    e.preventDefault();
    if (!queryInput.trim()) return;
    router.push(
      `/research/new?topic=${encodeURIComponent(queryInput.trim())}&mode=${encodeURIComponent(selectedMode)}`
    );
  };

  return (
    <div className="flex flex-col gap-10 w-full">
      {/* Hero & Autonomous Formulation */}
      <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 sm:p-10 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
        <div className="max-w-3xl mb-8">
          <h1 className="font-headline-lg text-4xl sm:text-5xl font-normal text-neutral-900 tracking-tight leading-[1.15]">
            Research deeper. <span className="italic font-light text-neutral-500">Think clearer.</span>
          </h1>
          <p className="text-neutral-500 text-sm sm:text-base mt-2.5 leading-relaxed font-light">
            Formulate complex hypotheses into structured syntheses, verified citation graphs, and decision-grade dossiers.
          </p>
        </div>

        {/* Search & Launch Input */}
        <form onSubmit={handleQuerySubmit} className="relative flex flex-col sm:flex-row items-stretch gap-3">
          <div className="flex-1 relative flex items-center">
            <span className="material-symbols-outlined text-neutral-400 absolute left-4 text-[20px]">
              explore
            </span>
            <input
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              className="w-full pl-12 pr-4 py-3.5 bg-neutral-50 hover:bg-neutral-100/70 focus:bg-white text-neutral-900 placeholder:text-neutral-400 rounded-xl border border-neutral-200/80 focus:outline-none focus:border-[#006972] focus:ring-1 focus:ring-[#006972] text-sm transition-all shadow-inner"
              placeholder="Ask anything... e.g. Evaluate solid-state battery electrolytes for grid storage"
              type="text"
            />
          </div>
          <button
            type="submit"
            className="h-12 px-6 bg-[#121316] hover:bg-neutral-800 text-white rounded-xl flex items-center justify-center gap-2 text-xs font-semibold tracking-wide transition-all shadow-sm"
          >
            <span>Execute Synthesis</span>
            <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
          </button>
        </form>

        {/* Mode Chips */}
        <div className="flex items-center gap-2 mt-5 overflow-x-auto select-none pt-1">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider mr-1">
            Mode:
          </span>
          {modes.map((m) => {
            const active = selectedMode === m.label;
            return (
              <button
                key={m.label}
                type="button"
                onClick={() => setSelectedMode(m.label)}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs transition-all ${
                  active
                    ? "bg-[#006972]/10 border border-[#006972] text-[#006972] font-semibold"
                    : "bg-neutral-50 border border-neutral-200/80 text-neutral-600 hover:bg-neutral-100"
                }`}
              >
                <span className="text-[11px]">{m.icon}</span>
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4-Card Executive Metrics Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col justify-between">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Research Runs
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {overview?.totalRuns !== undefined ? overview.totalRuns : 0}
            </span>
            <span className="text-xs font-semibold text-emerald-600">Active</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2">Active workspace total</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col justify-between">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Sources Ingested
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {(overview?.totalSourcesDiscovered !== undefined
                ? overview.totalSourcesDiscovered
                : overview?.totalSources !== undefined
                ? overview.totalSources
                : 0
              ).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-[#006972]">Indexed</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2">Peer-reviewed & verified</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col justify-between">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Verified Claims
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {(overview?.totalClaimsVerified !== undefined
                ? overview.totalClaimsVerified
                : overview?.totalClaims !== undefined
                ? overview.totalClaims
                : 0
              ).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-emerald-600">Corroborated</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2">Corroborated in graph</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col justify-between">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Synthesized Dossiers
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">
              {overview?.totalReports !== undefined ? overview.totalReports : 0}
            </span>
            <span className="text-xs font-semibold text-[#006972]">Complete</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2">Decision-grade exports</span>
        </div>
      </section>

      {/* Main Split: Active Synthesis & Recent Runs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column (8 cols): Active Run & Recent Archive */}
        <div className="lg:col-span-8 flex flex-col gap-8">
          {/* Active Synthesis Card */}
          {activeRun ? (
            <div className="rounded-2xl bg-[#121316] text-white p-8 shadow-lg border border-white/10 relative overflow-hidden">
              <div className="flex items-center justify-between border-b border-white/10 pb-4 mb-6">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#83f0fd] animate-pulse" />
                  <span className="font-mono-meta text-xs text-[#83f0fd] uppercase tracking-wider font-semibold">
                    Autonomous Run In Progress
                  </span>
                  <span className="text-white/20">|</span>
                  <span className="font-mono-meta text-xs text-neutral-400">
                    #{activeRun.id.slice(0, 8)}
                  </span>
                </div>
                <span className="text-xs font-mono-meta text-neutral-400">
                  Est. ~2 min remaining
                </span>
              </div>

              <div className="mb-6">
                <h2 className="font-headline-md text-2xl font-normal text-white leading-snug">
                  {activeRun.question || activeRun.title || activeRun.query}
                </h2>
              </div>

              {/* Stage Progress */}
              <div className="flex flex-col gap-2 mb-6">
                <div className="flex justify-between text-xs text-neutral-300 font-mono-meta">
                  <span>Phase 4 / 7: Evidence Triangulation & Contradiction Detection</span>
                  <span className="text-[#83f0fd] font-semibold">68%</span>
                </div>
                <div className="w-full bg-white/10 h-1.5 rounded-full overflow-hidden">
                  <div className="bg-[#83f0fd] h-full rounded-full transition-all duration-500" style={{ width: "68%" }} />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-white/10">
                <div className="flex items-center gap-6 text-xs text-neutral-400">
                  <span>{activeRun.sourcesCount || 0} Sources Found</span>
                  <span>{activeRun.claimsCount || 0} Claims Extracted</span>
                </div>
                <Link
                  href={`/research/${activeRun.id}`}
                  className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium transition-colors flex items-center gap-1.5"
                >
                  <span>Live Execution Console</span>
                  <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                </Link>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-white border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col sm:flex-row items-center justify-between gap-6">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-xl bg-[#006972]/10 flex items-center justify-center text-[#006972]">
                  <span className="material-symbols-outlined text-[24px]">biotech</span>
                </div>
                <div>
                  <h3 className="font-title-sm text-base font-semibold text-neutral-900">
                    No Active Synthesis Swarm
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5 font-light">
                    All previous research has been cleared. Formulate your hypothesis above to deploy a new swarm.
                  </p>
                </div>
              </div>
              <Link
                href="/research/new"
                className="px-4 py-2.5 rounded-lg bg-[#121316] text-white text-xs font-medium hover:bg-neutral-800 transition-colors shrink-0 flex items-center gap-1.5 shadow-xs"
              >
                <span className="material-symbols-outlined text-[15px]">add</span>
                <span>New Research</span>
              </Link>
            </div>
          )}

          {/* Recent Research Archive */}
          <div className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
            <div className="flex items-center justify-between pb-5 mb-5 border-b border-neutral-100">
              <h3 className="font-title-sm text-base font-semibold text-neutral-900">
                Recent Syntheses
              </h3>
              <Link
                href="/history"
                className="text-xs text-[#006972] hover:underline font-medium flex items-center gap-1"
              >
                <span>View Full Archive</span>
                <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </Link>
            </div>

            <div className="divide-y divide-neutral-100">
              {runs.length > 0 ? (
                runs.slice(0, 5).map((r) => {
                  const runTitle = r.title || r.question || `Research Run #${r.id.slice(0, 8)}`;
                  const isRunning = r.status === "RUNNING" || r.status === "VERIFYING" || r.status === "PLANNING";
                  const primaryLink = isRunning ? `/research/${r.id}` : `/reports/${r.id}`;

                  return (
                    <Link
                      key={r.id}
                      href={primaryLink}
                      className="py-4 flex items-center justify-between hover:bg-neutral-50/70 -mx-4 px-4 rounded-xl transition-colors group"
                    >
                      <div className="flex flex-col gap-1 min-w-0 pr-4">
                        <span className="text-sm font-medium text-neutral-900 group-hover:text-[#006972] transition-colors truncate">
                          {runTitle}
                        </span>
                        <span className="text-xs text-neutral-400 font-mono-meta">
                          {Array.isArray(r.domains) ? r.domains[0] : r.domain || "General Science"} · {r.sourcesCount || 0} sources · {formatResearchTimestamp(r.createdAt || r.startedAt || r.updatedAt)}
                        </span>
                      </div>
                      <span className="px-2.5 py-1 rounded-md text-[10px] font-mono-meta font-medium uppercase tracking-wider bg-neutral-100 text-neutral-600 group-hover:bg-[#006972]/10 group-hover:text-[#006972] transition-colors shrink-0">
                        {r.status || "Completed"}
                      </span>
                    </Link>
                  );
                })
              ) : (
                <div className="py-8 text-center text-xs text-neutral-400 font-light">
                  No previous research syntheses found in workspace.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column (4 cols): Swarm Intelligence & Quick Access */}
        <div className="lg:col-span-4 flex flex-col gap-8">
          {/* Swarm Roster Card */}
          <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-neutral-100">
              <span className="text-xs font-semibold text-neutral-900">Active Swarm Fleet</span>
              <span className="text-[11px] font-mono-meta text-emerald-600 font-medium">3 Running</span>
            </div>

            <div className="flex flex-col gap-3.5">
              {[
                { name: "FactVerifier-01", role: "Epistemic Verifier", status: "Active", task: "Cross-checking FDA 510(k) citations" },
                { name: "BioMed-Crawler", role: "Literature Extraction", status: "Active", task: "Ingesting NCT05912948 tables" },
                { name: "Chief-Synthesizer", role: "Dossier Drafting", status: "Active", task: "Formulating executive summary" },
              ].map((ag) => (
                <div key={ag.name} className="p-3.5 rounded-xl bg-neutral-50/80 border border-neutral-100 flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-900">{ag.name}</span>
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  </div>
                  <span className="text-[11px] text-neutral-400 font-mono-meta">{ag.role}</span>
                  <span className="text-xs text-neutral-600 mt-0.5 truncate">{ag.task}</span>
                </div>
              ))}
            </div>

            <Link
              href="/agent-activity"
              className="mt-5 w-full py-2.5 rounded-xl border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50 flex items-center justify-center gap-1.5 transition-colors"
            >
              <span>Agent Telemetry & Logs</span>
              <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
            </Link>
          </div>

          {/* Quick MCP Summary Card */}
          <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-neutral-100">
              <span className="text-xs font-semibold text-neutral-900">Connected Protocols</span>
              <span className="text-[11px] font-mono-meta text-neutral-400">4 Active</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {[
                { name: "Tavily Search", status: "14ms" },
                { name: "Exa Neural", status: "18ms" },
                { name: "Firecrawl", status: "42ms" },
                { name: "GitHub MCP", status: "88ms" },
              ].map((srv) => (
                <div key={srv.name} className="p-3 rounded-lg bg-neutral-50 border border-neutral-100 flex flex-col">
                  <span className="text-xs font-medium text-neutral-900 truncate">{srv.name}</span>
                  <span className="text-[10px] font-mono-meta text-emerald-600 mt-1">{srv.status} response</span>
                </div>
              ))}
            </div>

            <Link
              href="/mcp-integrations"
              className="mt-4 text-xs text-[#006972] hover:underline font-medium block text-center"
            >
              Configure Model Context Protocols →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
