"use client";

import React, { useState, useEffect, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { researchService } from "../../../services/researchService";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";
import ConfirmModal from "../../../components/ui/ConfirmModal";

function HistoryContent() {
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get("search") || "";
  const { currentWorkspace } = useWorkspace();

  const [runs, setRuns] = useState([]);
  const [searchTerm, setSearchTerm] = useState(initialSearch);
  const [selectedFilter, setSelectedFilter] = useState("all");
  const [confirmState, setConfirmState] = useState(null); // { mode: "single" | "all", runId?: string, title?: string }
  const [confirmLoading, setConfirmLoading] = useState(false);

  useEffect(() => {
    async function loadRuns() {
      try {
        const res = await researchService.listRuns({ limit: 50 });
        const backendRuns = res?.data || res?.items || [];

        // Synchronize and clean localStorage: purge fake or stale IDs not in backend
        if (typeof window !== "undefined") {
          try {
            const localRuns = JSON.parse(localStorage.getItem("rf_runs") || "[]");
            const backendIds = new Set(backendRuns.map((r) => r.id));
            const cleaned = localRuns.filter((lr) => backendIds.has(lr.id));
            localStorage.setItem("rf_runs", JSON.stringify(cleaned));
          } catch { }
        }

        const mapped = backendRuns.map((r) => ({
          ...r,
          title: r.question || r.title || `Research Run #${r.id.slice(0, 8)}`,
        }));

        setRuns(mapped);
      } catch {
        setRuns([]);
      }
    }
    loadRuns();
  }, [currentWorkspace?.id]);

  const handleDeleteRun = (run) => {
    setConfirmState({
      mode: "single",
      runId: run.id,
      title: run.title || run.question || `Research Run #${run.id.slice(0, 8)}`,
    });
  };

  const handleClearAll = () => {
    setConfirmState({
      mode: "all",
    });
  };

  const executeConfirmAction = async () => {
    if (!confirmState) return;
    setConfirmLoading(true);
    try {
      if (confirmState.mode === "single" && confirmState.runId) {
        try {
          await researchService.deleteRun(confirmState.runId);
        } catch (err) {
          console.warn("Delete error:", err);
        }
        setRuns((prev) => prev.filter((r) => r.id !== confirmState.runId));
      } else if (confirmState.mode === "all") {
        try {
          await researchService.clearAllRuns();
        } catch (err) {
          console.warn("Clear all error:", err);
        }
        setRuns([]);
      }
      setConfirmState(null);
    } finally {
      setConfirmLoading(false);
    }
  };

  const filteredRuns = runs.filter((r) => {
    const titleText = (r.title || r.question || "").toLowerCase();
    const domainText = (r.domain || "").toLowerCase();
    const query = searchTerm.toLowerCase();
    const matchesSearch = titleText.includes(query) || domainText.includes(query);
    const matchesStatus =
      selectedFilter === "all" ||
      (selectedFilter === "completed" && r.status === "COMPLETED") ||
      (selectedFilter === "active" && (r.status === "RUNNING" || r.status === "VERIFYING"));
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Title & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Research History
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Immutable archive of synthesized scientific dossiers, consensus traces, and verified citations.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative">
            <span className="material-symbols-outlined absolute left-3 top-2.5 text-[16px] text-neutral-400">
              search
            </span>
            <input
              type="text"
              placeholder="Search past research..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9 pr-4 py-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-900 focus:outline-none focus:border-[#006972] w-64 shadow-xs"
            />
          </div>

          <div className="flex items-center bg-white p-1 rounded-lg border border-neutral-200 text-xs shadow-xs">
            {["all", "active", "completed"].map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setSelectedFilter(f)}
                className={`px-3 py-1 rounded capitalize transition-colors ${selectedFilter === f
                    ? "bg-neutral-900 text-white font-medium shadow-xs"
                    : "text-neutral-500 hover:text-neutral-900"
                  }`}
              >
                {f}
              </button>
            ))}
          </div>
          {runs.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              className="px-3 py-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium transition-colors flex items-center gap-1.5"
              title="Clear all research runs from workspace"
            >
              <span className="material-symbols-outlined text-[15px]">delete_sweep</span>
              <span className="hidden sm:inline">Clear All</span>
            </button>
          )}

          <Link
            href="/research/new"
            className="px-3.5 py-2 rounded-lg bg-[#121316] text-white hover:bg-neutral-800 text-xs font-medium transition-colors flex items-center gap-1.5 shadow-xs"
          >
            <span className="material-symbols-outlined text-[15px]">add</span>
            <span>New Research</span>
          </Link>
        </div>
      </div>

      {/* Spacious Archive Table */}
      <div className="bg-white rounded-2xl border border-neutral-200/70 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-neutral-100 bg-neutral-50/50 text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
              <th className="py-4 px-6 font-medium">Research Topic</th>
              <th className="py-4 px-6 font-medium">Domain</th>
              <th className="py-4 px-6 font-medium">Status</th>
              <th className="py-4 px-6 font-medium">Sources</th>
              <th className="py-4 px-6 font-medium">Confidence</th>
              <th className="py-4 px-6 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {filteredRuns.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-16 text-center">
                  <div className="flex flex-col items-center justify-center gap-3 max-w-sm mx-auto">
                    <div className="w-12 h-12 rounded-2xl bg-neutral-100 flex items-center justify-center text-neutral-400">
                      <span className="material-symbols-outlined text-[24px]">science</span>
                    </div>
                    <span className="text-sm font-semibold text-neutral-900">
                      No Research Runs Found
                    </span>
                    <p className="text-xs text-neutral-400 leading-relaxed font-light">
                      All previous research has been removed. Formulate a new inquiry statement to deploy an autonomous synthesis swarm.
                    </p>
                    <Link
                      href="/research/new"
                      className="mt-2 px-4 py-2 rounded-lg bg-[#121316] text-white text-xs font-medium hover:bg-neutral-800 transition-colors shadow-xs"
                    >
                      + Formulate New Research
                    </Link>
                  </div>
                </td>
              </tr>
            ) : (
              filteredRuns.map((r) => {
                const runTitle = r.title || r.question || `Research Run #${r.id.slice(0, 8)}`;
                const isRunning = r.status === "RUNNING" || r.status === "VERIFYING" || r.status === "PLANNING";
                const primaryLink = isRunning ? `/research/${r.id}` : `/reports/${r.id}`;

                return (
                  <tr key={r.id} className="hover:bg-neutral-50/70 transition-colors group">
                    <td className="py-4 px-6 font-medium text-neutral-900 max-w-md">
                      <Link
                        href={primaryLink}
                        className="hover:text-[#006972] transition-colors line-clamp-1 text-sm font-serif"
                      >
                        {runTitle}
                      </Link>
                      <span className="text-[11px] text-neutral-400 font-mono block mt-0.5">
                        ID: #{r.id.slice(0, 12)} · {formatResearchTimestamp(r.createdAt || r.startedAt || r.updatedAt)}
                      </span>
                    </td>
                    <td className="py-4 px-6 text-neutral-600 font-medium">
                      {Array.isArray(r.domains) ? r.domains[0] : r.domain || "General Science"}
                    </td>
                    <td className="py-4 px-6">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono-meta uppercase tracking-wider ${r.status === "COMPLETED"
                            ? "bg-emerald-50 text-emerald-700 font-semibold"
                            : "bg-[#006972]/10 text-[#006972] font-semibold"
                          }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${r.status === "COMPLETED" ? "bg-emerald-500" : "bg-[#006972] animate-pulse"
                            }`}
                        />
                        {r.status || "COMPLETED"}
                      </span>
                    </td>
                    <td className="py-4 px-6 text-neutral-600 font-mono-meta">
                      {r.sourcesCount || 0} sources
                    </td>
                    <td className="py-4 px-6 font-mono-meta text-neutral-900 font-semibold">
                      {r.confidence != null ? `${r.confidence}%` : r.status === "COMPLETED" ? "--" : "In Progress"}
                    </td>
                    <td className="py-4 px-6 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Link
                          href={primaryLink}
                          className="px-3.5 py-1.5 rounded-lg border border-neutral-200 text-neutral-700 hover:bg-neutral-50 font-medium transition-colors"
                        >
                          {isRunning ? "Monitor Run" : "Read Dossier"}
                        </Link>
                        <Link
                          href={`/research/${r.id}`}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors"
                          title="Inspect Live Execution Trace"
                        >
                          <span className="material-symbols-outlined text-[17px]">terminal</span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleDeleteRun(r)}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                          title="Delete Research Run"
                        >
                          <span className="material-symbols-outlined text-[17px]">delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <ConfirmModal
        open={Boolean(confirmState)}
        title={
          confirmState?.mode === "all"
            ? "Clear Workspace Research History"
            : "Delete Research Run"
        }
        description={
          confirmState?.mode === "all"
            ? "This will permanently delete all research runs, reports, and evidence traces in this workspace. This action cannot be undone."
            : "Are you sure you want to permanently delete this research run and its generated dossier? This action cannot be undone."
        }
        itemLabel={confirmState?.title || ""}
        confirmLabel={confirmState?.mode === "all" ? "Clear All Runs" : "Delete Permanently"}
        cancelLabel="Keep Research"
        variant="danger"
        loading={confirmLoading}
        onConfirm={executeConfirmAction}
        onCancel={() => !confirmLoading && setConfirmState(null)}
      />
    </div>
  );
}

export default function ResearchHistoryPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-xs font-mono-meta text-neutral-400 uppercase tracking-wider">
          Loading Research Archive...
        </div>
      }
    >
      <HistoryContent />
    </Suspense>
  );
}
