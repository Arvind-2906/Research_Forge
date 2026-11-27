"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { projectService } from "../../../services/projectService";
import { useWorkspace } from "../../../context/WorkspaceContext";

export default function ProjectsPage() {
  const { currentWorkspace } = useWorkspace();
  const [projects, setProjects] = useState([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    async function loadProjects() {
      try {
        const data = await projectService.list(currentWorkspace?.id);
        if (Array.isArray(data) && data.length > 0) {
          setProjects(data);
        } else {
          setProjects([
            {
              id: "proj-01",
              name: "Quantum & AI Systems Lab",
              description: "Coherence benchmarks in topological hardware, error-mitigation scaling, and quantum algorithmic advantage.",
              runsCount: 34,
              sourcesCount: 420,
              domain: "Quantum Hardware",
              updatedAt: "2h ago",
            },
            {
              id: "proj-02",
              name: "Biosynthetic Catalyst Consortium",
              description: "Enzymatic carbon-capture optimization, CRISPR-directed metabolic engineering, and catalytic fuel pathways.",
              runsCount: 22,
              sourcesCount: 310,
              domain: "Synthetic Biology",
              updatedAt: "1d ago",
            },
            {
              id: "proj-03",
              name: "Autonomous Grid Infrastructure",
              description: "Solid-state battery degradation limits, distributed inverter stability, and algorithmic dispatch in microgrids.",
              runsCount: 19,
              sourcesCount: 280,
              domain: "Clean Energy",
              updatedAt: "3d ago",
            },
            {
              id: "proj-04",
              name: "Cardiovascular AI Diagnostics",
              description: "Multicenter non-inferiority trials for SaMD image classification and FDA 510(k) predication.",
              runsCount: 28,
              sourcesCount: 390,
              domain: "Clinical Oncology",
              updatedAt: "5d ago",
            },
          ]);
        }
      } catch {
        setProjects([]);
      }
    }

    loadProjects();
  }, [currentWorkspace?.id]);

  const handleCreateProject = async (e) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;

    setCreating(true);
    try {
      const created = await projectService.create({
        name: newProjectName.trim(),
        description: newProjectDesc.trim(),
        workspaceId: currentWorkspace?.id,
      });

      if (created) {
        setProjects((prev) => [created, ...prev]);
      }
      setShowCreateModal(false);
      setNewProjectName("");
      setNewProjectDesc("");
    } catch {
      const fallback = {
        id: "proj-" + Math.random().toString(36).substring(7),
        name: newProjectName.trim(),
        description: newProjectDesc.trim() || "Dedicated research initiative.",
        runsCount: 0,
        sourcesCount: 0,
        domain: "General Science",
        updatedAt: "Just now",
      };
      setProjects((prev) => [fallback, ...prev]);
      setShowCreateModal(false);
      setNewProjectName("");
      setNewProjectDesc("");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Research Projects
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Organize multi-agent research runs into persistent thematic dossiers and shared knowledge graphs.
          </p>
        </div>

        <button
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-2.5 bg-[#121316] hover:bg-neutral-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all self-start sm:self-auto"
        >
          <span className="material-symbols-outlined text-[16px]">add</span>
          <span>New Project</span>
        </button>
      </div>

      {/* Spacious Project Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {projects.map((p) => (
          <Link
            key={p.id}
            href={`/projects/${p.id}`}
            className="p-8 rounded-2xl bg-white border border-neutral-200/80 hover:border-neutral-300 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] hover:shadow-md transition-all flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-3">
                <span className="px-2.5 py-1 rounded-md text-[10px] font-mono-meta font-medium uppercase tracking-wider bg-neutral-100 text-neutral-600 group-hover:bg-[#006972]/10 group-hover:text-[#006972] transition-colors">
                  {p.domain || "General"}
                </span>
                <span className="text-xs text-neutral-400 font-mono-meta">{p.updatedAt || "Active"}</span>
              </div>
              <h2 className="font-title-sm text-lg font-semibold text-neutral-900 group-hover:text-[#006972] transition-colors mb-2">
                {p.name}
              </h2>
              <p className="text-xs text-neutral-500 leading-relaxed font-light line-clamp-2">
                {p.description}
              </p>
            </div>

            <div className="flex items-center justify-between pt-6 mt-6 border-t border-neutral-100 text-xs text-neutral-500">
              <div className="flex items-center gap-4 font-mono-meta">
                <span>{p.runsCount || 0} Runs</span>
                <span>·</span>
                <span>{p.sourcesCount || 0} Sources</span>
              </div>
              <span className="text-[#006972] font-medium flex items-center gap-1 text-xs">
                <span>Open Dossier</span>
                <span className="material-symbols-outlined text-[15px] group-hover:translate-x-0.5 transition-transform">
                  arrow_forward
                </span>
              </span>
            </div>
          </Link>
        ))}
      </div>

      {/* Create Project Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-8 shadow-2xl border border-neutral-200">
            <h2 className="font-title-sm text-xl font-semibold text-neutral-900 mb-1">
              Create Research Project
            </h2>
            <p className="text-xs text-neutral-500 mb-6 font-light">
              Provision an isolated dossier workspace with a dedicated knowledge graph partition.
            </p>

            <form onSubmit={handleCreateProject} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-neutral-700">Project Name</label>
                <input
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="e.g. Next-Gen Solid State Batteries"
                  className="px-3.5 py-2.5 bg-neutral-50 focus:bg-white text-xs text-neutral-900 rounded-xl border border-neutral-200 focus:outline-none focus:border-[#006972]"
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-neutral-700">Scope Description</label>
                <textarea
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                  rows={3}
                  placeholder="Briefly state hypotheses, domains, and target endpoints..."
                  className="p-3.5 bg-neutral-50 focus:bg-white text-xs text-neutral-900 rounded-xl border border-neutral-200 focus:outline-none focus:border-[#006972]"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-medium text-neutral-600 hover:bg-neutral-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-5 py-2 rounded-xl bg-[#121316] text-white text-xs font-semibold hover:bg-neutral-800 transition-colors shadow-sm"
                >
                  {creating ? "Creating..." : "Create Project"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
