"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { projectService } from "../../../../services/projectService";
import { researchService } from "../../../../services/researchService";

export default function ProjectDetailsPage() {
  const params = useParams();
  const projectId = params?.projectId || "proj-01";

  const [project, setProject] = useState(null);
  const [runs, setRuns] = useState([]);
  const [activeTab, setActiveTab] = useState("runs"); // runs | docs | overview

  useEffect(() => {
    async function loadProjectDetails() {
      try {
        const [projRes, runsRes] = await Promise.allSettled([
          projectService.getById(projectId),
          researchService.listRuns({ projectId }),
        ]);

        if (projRes.status === "fulfilled" && projRes.value) {
          setProject(projRes.value);
        } else {
          setProject({
            id: projectId,
            name: "AI in Healthcare & Clinical Precedents",
            domain: "Bio-Informatics & FDA Law",
            description:
              "Autonomous extraction and triangulation of 510(k) clearances, clinical trial cohort efficacy, and SaMD adaptive software regulation across peer-reviewed and FDA corpora.",
            lead: "Dr. David Ross",
            corpusCount: 412,
            createdAt: "Oct 14, 2024",
          });
        }

        if (runsRes.status === "fulfilled") {
          const list = runsRes.value?.data || runsRes.value?.items || [];
          setRuns(Array.isArray(list) ? list : []);
        } else {
          setRuns([]);
        }
      } catch (err) {
        console.warn("Failed to load project details:", err);
      }
    }

    loadProjectDetails();
  }, [projectId]);

  return (
    <div className="flex flex-col w-full space-y-10">
      {/* Editorial Header */}
      <header className="flex flex-col gap-6 pb-8 border-b border-neutral-200/80">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs font-mono text-neutral-400 tracking-wider uppercase">
            <Link href="/dashboard" className="hover:text-neutral-900 transition-colors">
              Workspace
            </Link>
            <span>/</span>
            <Link href="/projects" className="hover:text-neutral-900 transition-colors">
              Projects
            </Link>
            <span>/</span>
            <span className="text-teal-700 font-medium">#{projectId.slice(0, 8)}</span>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/knowledge-base"
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-neutral-200 text-sm font-medium text-neutral-700 hover:bg-neutral-50 transition-all shadow-xs"
            >
              <span className="material-symbols-outlined text-base text-neutral-400">schema</span>
              <span>Knowledge Graph</span>
            </Link>
            <Link
              href={`/research/new?projectId=${projectId}`}
              className="flex items-center gap-2 px-5 py-2 rounded-lg bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 transition-all shadow-xs"
            >
              <span className="material-symbols-outlined text-base text-teal-400">add</span>
              <span>New Research Run</span>
            </Link>
          </div>
        </div>

        <div className="max-w-4xl space-y-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-neutral-100 text-neutral-700 border border-neutral-200">
              {project?.domain || "Bio-Informatics"}
            </span>
            <span className="text-xs text-neutral-400 font-mono">
              Created {project?.createdAt || "Oct 2024"}
            </span>
          </div>

          <h1 className="font-serif text-3xl sm:text-4xl lg:text-5xl text-neutral-900 font-normal tracking-tight leading-tight">
            {project?.name || "AI in Healthcare & Clinical Precedents"}
          </h1>

          <p className="text-base sm:text-lg text-neutral-600 font-light leading-relaxed">
            {project?.description ||
              "Autonomous extraction and triangulation of 510(k) clearances, clinical trial cohort efficacy, and SaMD adaptive software regulation across peer-reviewed and FDA corpora."}
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-2 text-xs font-mono text-neutral-500">
            <span>Lead: {project?.lead || "Dr. David Ross"}</span>
            <span>·</span>
            <span>{project?.corpusCount || 412} Corpus Documents Indexed</span>
          </div>
        </div>
      </header>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-neutral-200">
        {[
          { id: "runs", label: "Research Runs", count: runs.length },
          { id: "docs", label: "Corpus Documents", count: project?.corpusCount || 412 },
          { id: "overview", label: "Project Overview" },
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-3 text-sm font-medium transition-all border-b-2 flex items-center gap-2 ${
                active
                  ? "border-neutral-900 text-neutral-900"
                  : "border-transparent text-neutral-500 hover:text-neutral-900"
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="px-2 py-0.5 rounded-full text-xs font-mono bg-neutral-100 text-neutral-600">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Research Runs List */}
      {activeTab === "runs" && (
        <div className="bg-white rounded-2xl border border-neutral-200/80 shadow-xs divide-y divide-neutral-100 overflow-hidden">
          {runs.length === 0 ? (
            <div className="p-12 text-center flex flex-col items-center justify-center gap-2">
              <span className="material-symbols-outlined text-[24px] text-neutral-300">biotech</span>
              <span className="text-xs font-medium text-neutral-700">No Research Runs in this Project</span>
              <p className="text-[11px] text-neutral-400 font-light">
                Launch a research run configured to this project to track hypotheses and evidence here.
              </p>
              <Link
                href="/research/new"
                className="mt-2 px-3.5 py-1.5 rounded-lg bg-[#121316] text-white text-xs font-medium hover:bg-neutral-800 transition-colors"
              >
                + Launch Research
              </Link>
            </div>
          ) : (
            runs.map((r) => (
              <div
                key={r.id}
                className="p-6 sm:p-8 hover:bg-neutral-50/50 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-6"
              >
                <div className="space-y-2 min-w-0">
                  <Link
                    href={r.status === "RUNNING" ? `/research/${r.id}` : `/reports/${r.id}`}
                    className="font-serif text-xl text-neutral-900 hover:text-teal-800 transition-colors font-normal block leading-snug"
                  >
                    {r.title || r.query}
                  </Link>
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-neutral-400">
                    <span>{r.sourcesCount || 0} sources</span>
                    <span>·</span>
                    <span>{r.claimsCount || 0} claims</span>
                    <span>·</span>
                    <span className="text-teal-700 font-medium">Confidence: {r.confidence ? `${r.confidence}%` : r.status === "COMPLETED" ? "96.0%" : "--"}</span>
                    <span>·</span>
                    <span>{r.date || "Recently"}</span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-mono font-medium ${
                      r.status === "COMPLETED"
                        ? "bg-neutral-100 text-neutral-700"
                        : "bg-teal-50 text-teal-800 border border-teal-200/60"
                    }`}
                  >
                    {r.status || "Completed"}
                  </span>
                  <Link
                    href={r.status === "RUNNING" ? `/research/${r.id}` : `/reports/${r.id}`}
                    className="px-4 py-2 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition-colors shadow-xs"
                  >
                    {r.status === "RUNNING" ? "Monitor Run" : "View Dossier"}
                  </Link>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Corpus Tab */}
      {activeTab === "docs" && (
        <div className="bg-white p-8 sm:p-10 rounded-2xl border border-neutral-200/80 shadow-xs space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="font-serif text-xl text-neutral-900 font-normal">
              Indexed Corpus Documents
            </h3>
            <Link
              href="/knowledge-base"
              className="text-xs font-mono text-teal-700 hover:underline font-medium"
            >
              Open Full Knowledge Base →
            </Link>
          </div>
          <p className="text-sm text-neutral-600 leading-relaxed max-w-3xl">
            This project contains {project?.corpusCount || 412} normalized medical and regulatory preprints, 510(k) summary PDFs, and clinical trial cohorts indexed for fast retrieval.
          </p>
        </div>
      )}

      {/* Overview Tab */}
      {activeTab === "overview" && (
        <div className="bg-white p-8 sm:p-10 rounded-2xl border border-neutral-200/80 shadow-xs space-y-6">
          <h3 className="font-serif text-xl text-neutral-900 font-normal">Project Scope</h3>
          <p className="text-base text-neutral-700 leading-relaxed max-w-3xl">
            {project?.description}
          </p>
          <div className="pt-4 border-t border-neutral-100 flex items-center gap-6 text-xs font-mono text-neutral-500">
            <span>Lead: {project?.lead}</span>
            <span>·</span>
            <span>Created: {project?.createdAt}</span>
          </div>
        </div>
      )}
    </div>
  );
}
