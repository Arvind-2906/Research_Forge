"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { projectService } from "../../../services/projectService";
import { researchService } from "../../../services/researchService";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";
import ConfirmModal from "../../../components/ui/ConfirmModal";

export default function ProjectsPage() {
  const { currentWorkspace } = useWorkspace();
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [availableRuns, setAvailableRuns] = useState([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [selectedRunIds, setSelectedRunIds] = useState([]);
  const [runSearch, setRunSearch] = useState("");

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const data = await projectService.list(currentWorkspace?.id);
      setProjects(Array.isArray(data) ? data : []);
    } catch {
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace?.id]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const openCreateModal = async () => {
    setErrorMsg("");
    setSelectedRunIds([]);
    setRunSearch("");
    setShowCreateModal(true);
    setLoadingRuns(true);
    try {
      const res = await researchService.listRuns({ limit: 50 });
      const list = res?.data || res?.items || [];
      setAvailableRuns(Array.isArray(list) ? list : []);
    } catch {
      setAvailableRuns([]);
    } finally {
      setLoadingRuns(false);
    }
  };

  const toggleRunSelection = (runId) => {
    setSelectedRunIds((prev) =>
      prev.includes(runId) ? prev.filter((id) => id !== runId) : [...prev, runId]
    );
  };

  const handleCreateProject = async (e) => {
    e.preventDefault();
    const title = newProjectName.trim();
    if (!title) return;

    setCreating(true);
    setErrorMsg("");
    try {
      const created = await projectService.create({
        title,
        description: newProjectDesc.trim() || undefined,
        workspaceId: currentWorkspace?.id,
        ...(selectedRunIds.length > 0 ? { runIds: selectedRunIds } : {}),
      });

      if (selectedRunIds.length > 0 || !created) {
        await loadProjects();
      } else {
        setProjects((prev) => [created, ...prev]);
      }
      setShowCreateModal(false);
      setNewProjectName("");
      setNewProjectDesc("");
      setSelectedRunIds([]);
      setRunSearch("");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to create project.");
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setErrorMsg("");
    try {
      await projectService.delete(deleteTarget.id);
      setProjects((prev) => prev.filter((p) => p.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setErrorMsg(err?.message || "Failed to delete project.");
    } finally {
      setDeleting(false);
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
          type="button"
          onClick={openCreateModal}
          className="px-4 py-2.5 bg-[#121316] hover:bg-neutral-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all self-start sm:self-auto"
        >
          <span className="material-symbols-outlined text-[16px]">add</span>
          <span>New Project</span>
        </button>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg("")}
            className="font-bold opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Spacious Project Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-pulse">
          {[1, 2].map((i) => (
            <div key={i} className="h-52 rounded-2xl bg-neutral-100 border border-neutral-200/70" />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="p-14 rounded-2xl bg-white border border-neutral-200/80 text-center flex flex-col items-center gap-3 shadow-xs">
          <span className="material-symbols-outlined text-3xl text-neutral-300">folder_open</span>
          <h2 className="text-sm font-semibold text-neutral-900">No Research Projects Yet</h2>
          <p className="text-xs text-neutral-500 font-light max-w-md">
            Create a research project to group related inquiries, runs, and uploaded corpus documents together.
          </p>
          <button
            type="button"
            onClick={openCreateModal}
            className="mt-2 px-4 py-2 bg-[#121316] text-white rounded-xl text-xs font-semibold hover:bg-neutral-800 transition-colors"
          >
            + New Project
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {projects.map((p) => {
            const title = p.title || p.name || "Untitled Project";
            const runsCount = p.runsCount ?? p._count?.runs ?? 0;
            const sourcesCount = p.sourcesCount ?? p._count?.documents ?? 0;
            const dateLabel = formatResearchTimestamp(p.updatedAt || p.createdAt);

            return (
              <Link
                key={p.id}
                href={`/projects/${p.id}`}
                className="p-8 rounded-2xl bg-white border border-neutral-200/80 hover:border-neutral-300 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] hover:shadow-md transition-all flex flex-col justify-between group"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="px-2.5 py-1 rounded-md text-[10px] font-mono-meta font-medium uppercase tracking-wider bg-neutral-100 text-neutral-600 group-hover:bg-[#006972]/10 group-hover:text-[#006972] transition-colors">
                      {p.domain || p.status || "ACTIVE"}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-neutral-400 font-mono-meta">
                        {dateLabel}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDeleteTarget(p);
                        }}
                        className="p-1 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        title="Delete project"
                        aria-label={`Delete project ${title}`}
                      >
                        <span className="material-symbols-outlined text-[17px]">delete</span>
                      </button>
                    </div>
                  </div>
                  <h2 className="font-title-sm text-lg font-semibold text-neutral-900 group-hover:text-[#006972] transition-colors mb-2">
                    {title}
                  </h2>
                  <p className="text-xs text-neutral-500 leading-relaxed font-light line-clamp-2">
                    {p.description || "Dedicated research dossier and workspace project."}
                  </p>
                </div>

                <div className="flex items-center justify-between pt-6 mt-6 border-t border-neutral-100 text-xs text-neutral-500">
                  <div className="flex items-center gap-4 font-mono-meta">
                    <span>{runsCount} {runsCount === 1 ? "Run" : "Runs"}</span>
                    <span>·</span>
                    <span>{sourcesCount} {sourcesCount === 1 ? "Source" : "Sources"}</span>
                  </div>
                  <span className="text-[#006972] font-medium flex items-center gap-1 text-xs">
                    <span>Open Dossier</span>
                    <span className="material-symbols-outlined text-[15px] group-hover:translate-x-0.5 transition-transform">
                      arrow_forward
                    </span>
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}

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

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-neutral-700">
                    Add Existing Research (Optional)
                  </label>
                  {selectedRunIds.length > 0 && (
                    <span className="text-[11px] font-mono-meta text-[#006972] font-semibold">
                      {selectedRunIds.length} selected
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={runSearch}
                  onChange={(e) => setRunSearch(e.target.value)}
                  placeholder="Filter existing research runs..."
                  className="px-3 py-2 bg-neutral-50 focus:bg-white text-xs text-neutral-900 rounded-xl border border-neutral-200 focus:outline-none focus:border-[#006972]"
                />
                <div className="max-h-44 overflow-y-auto rounded-xl border border-neutral-200 divide-y divide-neutral-100 bg-neutral-50/40">
                  {loadingRuns ? (
                    <div className="p-4 text-xs text-neutral-400 text-center">
                      Loading workspace research runs...
                    </div>
                  ) : availableRuns.length === 0 ? (
                    <div className="p-4 text-xs text-neutral-400 text-center">
                      No existing research runs found in workspace.
                    </div>
                  ) : (
                    availableRuns
                      .filter((r) => {
                        const q = runSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (r.title || r.question || "").toLowerCase().includes(q);
                      })
                      .map((r) => {
                        const checked = selectedRunIds.includes(r.id);
                        return (
                          <label
                            key={r.id}
                            className="p-3 flex items-start gap-3 cursor-pointer hover:bg-white transition-colors"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRunSelection(r.id)}
                              className="mt-0.5 accent-[#006972]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium text-neutral-900 line-clamp-1">
                                {r.title || r.question}
                              </div>
                              <div className="text-[11px] text-neutral-400 font-mono-meta flex items-center gap-2 mt-0.5">
                                <span>{r.status}</span>
                                <span>·</span>
                                <span className="truncate">
                                  {r.project?.isUnassigned
                                    ? "Unassigned"
                                    : r.project?.title || "Workspace"}
                                </span>
                              </div>
                            </div>
                          </label>
                        );
                      })
                  )}
                </div>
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
                  className="px-5 py-2 rounded-xl bg-[#121316] text-white text-xs font-semibold hover:bg-neutral-800 transition-colors shadow-sm disabled:opacity-60"
                >
                  {creating ? "Creating..." : "Create Project"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Research Project?"
        description={`This will permanently delete "${deleteTarget?.title || deleteTarget?.name || "this project"}" and all research runs and reports inside it. This action cannot be undone.`}
        confirmLabel="Delete Project"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
