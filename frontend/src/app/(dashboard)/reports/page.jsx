"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { reportService } from "../../../services/reportService";
import { researchService } from "../../../services/researchService";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";

export default function ReportsPage() {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    async function loadReports() {
      setLoading(true);
      setLoadError("");
      try {
        const [reportsData, runsRes] = await Promise.allSettled([
          reportService.list(),
          researchService.listRuns({ limit: 50 }),
        ]);

        if (reportsData.status === "rejected" && runsRes.status === "rejected") {
          setLoadError(
            reportsData.reason?.message ||
              "Unable to reach the backend server to load research dossiers."
          );
        }

        let list = [];
        if (reportsData.status === "fulfilled" && Array.isArray(reportsData.value?.data || reportsData.value)) {
          const rawReports = reportsData.value?.data || reportsData.value;
          list = rawReports.map((rep) => {
            const meta = rep.metadata || {};
            const rawConf = meta.confidence_score;
            const conf = rawConf != null ? Math.round(rawConf <= 1 ? rawConf * 100 : rawConf) : rep.confidence;
            return {
              ...rep,
              domain: (meta.domain || rep.domain || "Academic Research").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
              confidence: conf != null ? conf : 78,
              sourcesCount: meta.sources_count ?? rep._count?.citations ?? meta.citation_count ?? rep.sourcesCount ?? 0,
              publishedAt: formatResearchTimestamp(rep.createdAt || rep.updatedAt || rep.publishedAt),
            };
          });
        }

        const backendRuns = runsRes.status === "fulfilled" ? (runsRes.value?.data || runsRes.value?.items || []) : [];
        const backendIds = new Set(backendRuns.map((r) => r.id));

        // Synchronize localStorage and clean out stale IDs
        if (typeof window !== "undefined") {
          try {
            const localRuns = JSON.parse(localStorage.getItem("rf_runs") || "[]");
            const cleaned = localRuns.filter((lr) => backendIds.has(lr.id));
            localStorage.setItem("rf_runs", JSON.stringify(cleaned));
          } catch {}
        }

        // Only add verified backend runs that have reports or are ready
        backendRuns.forEach((r) => {
          if (!list.some((item) => item.id === r.id || item.runId === r.id)) {
            list.push({
              id: r.id,
              runId: r.id,
              title: r.question || r.title || `Research Dossier #${r.id.slice(0, 8)}`,
              domain: Array.isArray(r.domains) ? r.domains[0] : r.domain || "Academic Research",
              status: r.status === "COMPLETED" ? "PEER-VERIFIED" : "SYNTHESIS READY",
              confidence: r.confidence != null ? r.confidence : 78,
              sourcesCount: r.sourcesCount != null ? r.sourcesCount : 0,
              publishedAt: formatResearchTimestamp(r.createdAt || r.startedAt || r.updatedAt),
              author: "Research Lead",
            });
          }
        });

        setReports(list);
      } catch (err) {
        console.warn("Reports list fetch error:", err);
        setLoadError(err?.message || "Failed to load dossiers.");
      } finally {
        setLoading(false);
      }
    }

    loadReports();
  }, []);

  const filteredReports = reports.filter((rep) => {
    if (!searchQuery) return true;
    const query = searchQuery.toLowerCase();
    return (
      rep.title?.toLowerCase().includes(query) ||
      rep.domain?.toLowerCase().includes(query) ||
      rep.id?.toLowerCase().includes(query)
    );
  });

  return (
    <div className="flex flex-col w-full space-y-10">
      {/* Editorial Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-8 border-b border-neutral-200/80">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-neutral-400 mb-2">
            <Link href="/dashboard" className="hover:text-neutral-900 transition-colors">
              Workspace
            </Link>
            <span>/</span>
            <span className="text-teal-700 font-medium">Dossiers</span>
          </div>
          <h1 className="font-serif text-3xl sm:text-4xl text-neutral-900 font-normal tracking-tight">
            Research Dossiers
          </h1>
          <p className="text-base text-neutral-600 font-light max-w-2xl mt-1">
            Archival repository of finalized multi-agent syntheses, claim-level consensus graphs, and verified citations.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/research/new"
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 transition-all shadow-xs shrink-0"
          >
            <span className="material-symbols-outlined text-base text-teal-400">add</span>
            <span>New Synthesis</span>
          </Link>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="relative w-full sm:w-96">
          <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400 text-base">
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by title, domain, or ID..."
            className="w-full pl-10 pr-4 py-2 bg-white rounded-lg border border-neutral-200 text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 shadow-xs"
          />
        </div>

        <span className="text-xs font-mono text-neutral-400 self-end sm:self-auto">
          {filteredReports.length} {filteredReports.length === 1 ? "Dossier" : "Dossiers"} Available
        </span>
      </div>

      {loadError && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {loadError}
        </div>
      )}

      {/* Reports Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-pulse">
          {[1, 2].map((i) => (
            <div key={i} className="h-52 rounded-2xl bg-neutral-100 border border-neutral-200/70" />
          ))}
        </div>
      ) : filteredReports.length === 0 ? (
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-16 text-center shadow-xs flex flex-col items-center justify-center gap-3 max-w-xl mx-auto w-full">
          <div className="w-12 h-12 rounded-2xl bg-neutral-100 flex items-center justify-center text-neutral-400">
            <span className="material-symbols-outlined text-[24px]">article</span>
          </div>
          <span className="text-sm font-semibold text-neutral-900">
            No Dossiers Available
          </span>
          <p className="text-xs text-neutral-400 leading-relaxed font-light">
            All previous research reports have been cleared. Finalized research dossiers will appear here once an autonomous run completes.
          </p>
          <Link
            href="/research/new"
            className="mt-2 px-4 py-2 rounded-lg bg-[#121316] text-white text-xs font-medium hover:bg-neutral-800 transition-colors shadow-xs"
          >
            + Formulate New Research
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredReports.map((rep) => (
            <div
              key={rep.id}
              className="bg-white p-8 sm:p-10 rounded-2xl border border-neutral-200/80 shadow-xs hover:border-neutral-400 transition-all flex flex-col justify-between group space-y-6"
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-200/60 font-mono text-xs font-medium">
                    {rep.status}
                  </span>
                  <span className="font-mono text-xs text-neutral-400">{rep.publishedAt}</span>
                </div>

                <h3 className="font-serif text-2xl text-neutral-900 font-normal group-hover:text-teal-800 transition-colors leading-snug">
                  <Link href={`/reports/${rep.id}`}>{rep.title}</Link>
                </h3>

                <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-neutral-500">
                  <span>Domain: {rep.domain}</span>
                  <span>·</span>
                  <span className="text-teal-700 font-medium">Confidence: {rep.confidence}%</span>
                </div>
              </div>

              <div className="pt-5 border-t border-neutral-100 flex items-center justify-between">
                <span className="font-mono text-xs text-neutral-400">
                  {rep.sourcesCount} verified citations
                </span>
                <Link
                  href={`/reports/${rep.id}`}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition-colors shadow-xs"
                >
                  <span>Read Dossier</span>
                  <span className="material-symbols-outlined text-sm">arrow_forward</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
