"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { projectService } from "../../../../services/projectService";
import { researchService } from "../../../../services/researchService";
import { documentService } from "../../../../services/documentService";
import { formatResearchTimestamp } from "../../../../lib/utils/dateFormat";
import ConfirmModal from "../../../../components/ui/ConfirmModal";

export default function ProjectDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params?.projectId || "";

  const [project, setProject] = useState(null);
  const [runs, setRuns] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [activeTab, setActiveTab] = useState("runs"); // runs | docs | overview
  const [errorMsg, setErrorMsg] = useState("");

  const [showDeleteProjectModal, setShowDeleteProjectModal] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);

  const [deleteRunTarget, setDeleteRunTarget] = useState(null);
  const [deletingRun, setDeletingRun] = useState(false);

  const [removeRunTarget, setRemoveRunTarget] = useState(null);
  const [removingRun, setRemovingRun] = useState(false);

  const [showAttachModal, setShowAttachModal] = useState(false);
  const [workspaceRuns, setWorkspaceRuns] = useState([]);
  const [loadingWorkspaceRuns, setLoadingWorkspaceRuns] = useState(false);
  const [selectedAttachIds, setSelectedAttachIds] = useState([]);
  const [attachSearch, setAttachSearch] = useState("");
  const [attachingRuns, setAttachingRuns] = useState(false);

  const [deleteDocTarget, setDeleteDocTarget] = useState(null);
  const [deletingDoc, setDeletingDoc] = useState(false);

  const loadProjectDetails = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setNotFound(false);
    try {
      const [projRes, runsRes, docsRes] = await Promise.allSettled([
        projectService.getById(projectId),
        researchService.listRuns({ projectId, limit: 50 }),
        projectService.getDocuments(projectId, 50),
      ]);

      if (projRes.status === "fulfilled" && projRes.value) {
        setProject(projRes.value);
      } else {
        setProject(null);
        setNotFound(true);
      }

      if (runsRes.status === "fulfilled") {
        const list = runsRes.value?.data || runsRes.value?.items || [];
        setRuns(Array.isArray(list) ? list : []);
      } else {
        setRuns([]);
      }

      if (docsRes.status === "fulfilled") {
        setDocuments(Array.isArray(docsRes.value) ? docsRes.value : []);
      } else {
        setDocuments([]);
      }
    } catch (err) {
      console.warn("Failed to load project details:", err);
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    loadProjectDetails();
  }, [loadProjectDetails]);

  const handleConfirmDeleteProject = async () => {
    setDeletingProject(true);
    setErrorMsg("");
    try {
      await projectService.delete(projectId);
      router.push("/projects");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to delete project.");
      setShowDeleteProjectModal(false);
    } finally {
      setDeletingProject(false);
    }
  };

  const handleConfirmDeleteRun = async () => {
    if (!deleteRunTarget) return;
    setDeletingRun(true);
    setErrorMsg("");
    try {
      await researchService.deleteRun(deleteRunTarget.id);
      setRuns((prev) => prev.filter((r) => r.id !== deleteRunTarget.id));
      setDeleteRunTarget(null);
    } catch (err) {
      setErrorMsg(err?.message || "Failed to delete research run.");
    } finally {
      setDeletingRun(false);
    }
  };

  const handleConfirmRemoveRun = async () => {
    if (!removeRunTarget) return;
    setRemovingRun(true);
    setErrorMsg("");
    try {
      await projectService.removeRun(projectId, removeRunTarget.id);
      setRemoveRunTarget(null);
      await loadProjectDetails();
    } catch (err) {
      setErrorMsg(err?.message || "Failed to remove research from project.");
    } finally {
      setRemovingRun(false);
    }
  };

  const openAttachModal = async () => {
    setErrorMsg("");
    setSelectedAttachIds([]);
    setAttachSearch("");
    setShowAttachModal(true);
    setLoadingWorkspaceRuns(true);
    try {
      const res = await researchService.listRuns({ limit: 100 });
      const list = res?.data || res?.items || [];
      const currentIds = new Set(runs.map((r) => r.id));
      setWorkspaceRuns(
        (Array.isArray(list) ? list : []).filter(
          (r) => r.projectId !== projectId && !currentIds.has(r.id)
        )
      );
    } catch {
      setWorkspaceRuns([]);
    } finally {
      setLoadingWorkspaceRuns(false);
    }
  };

  const toggleAttachSelection = (runId) => {
    setSelectedAttachIds((prev) =>
      prev.includes(runId) ? prev.filter((id) => id !== runId) : [...prev, runId]
    );
  };

  const handleConfirmAttachRuns = async (e) => {
    e.preventDefault();
    if (selectedAttachIds.length === 0) return;
    setAttachingRuns(true);
    setErrorMsg("");
    try {
      await projectService.attachRuns(projectId, selectedAttachIds);
      setShowAttachModal(false);
      setSelectedAttachIds([]);
      await loadProjectDetails();
    } catch (err) {
      setErrorMsg(err?.message || "Failed to add selected research runs.");
    } finally {
      setAttachingRuns(false);
    }
  };

  const handleConfirmDeleteDoc = async () => {
    if (!deleteDocTarget) return;
    setDeletingDoc(true);
    setErrorMsg("");
    try {
      await documentService.delete(deleteDocTarget.id);
      setDocuments((prev) => prev.filter((d) => d.id !== deleteDocTarget.id));
      setDeleteDocTarget(null);
    } catch (err) {
      setErrorMsg(err?.message || "Failed to delete document.");
    } finally {
      setDeletingDoc(false);
    }
  };

  const projectTitle = project?.title || project?.name || "Untitled Project";
  const totalRunSources = runs.reduce((sum, r) => sum + (Number(r.sourcesCount) || 0), 0);
  const totalSources = Math.max(project?.sourcesCount ?? 0, totalRunSources + documents.length);

  if (loading) {
    return (
      <div className="flex flex-col w-full space-y-6 animate-pulse py-6">
        <div className="h-6 w-48 bg-neutral-200 rounded" />
        <div className="h-10 w-2/3 bg-neutral-200 rounded" />
        <div className="h-44 bg-neutral-100 rounded-2xl border border-neutral-200/70" />
      </div>
    );
  }

  if (notFound || !project) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center gap-4">
        <span className="material-symbols-outlined text-4xl text-neutral-300">folder_off</span>
        <h1 className="font-serif text-3xl text-neutral-900">Project Not Found</h1>
        <p className="text-sm text-neutral-500 font-light max-w-md">
          This research project does not exist or has already been deleted.
        </p>
        <Link
          href="/projects"
          className="px-5 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800 transition-colors"
        >
          Back to Research Projects
        </Link>
      </div>
    );
  }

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

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowDeleteProjectModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-neutral-200 text-sm font-medium text-neutral-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50/50 transition-all shadow-xs"
            >
              <span className="material-symbols-outlined text-base">delete</span>
              <span>Delete Project</span>
            </button>
            <Link
              href={`/knowledge-base?projectId=${projectId}`}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-neutral-200 text-sm font-medium text-neutral-700 hover:bg-neutral-50 transition-all shadow-xs"
            >
              <span className="material-symbols-outlined text-base text-neutral-400">schema</span>
              <span>Knowledge Graph</span>
            </Link>
            <button
              type="button"
              onClick={openAttachModal}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-neutral-200 text-sm font-medium text-neutral-700 hover:bg-neutral-50 transition-all shadow-xs"
            >
              <span className="material-symbols-outlined text-base text-[#006972]">playlist_add</span>
              <span>Add Existing Research</span>
            </button>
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
              {project.domain || project.status || "ACTIVE"}
            </span>
            <span className="text-xs text-neutral-400 font-mono">
              Created {formatResearchTimestamp(project.createdAt)}
            </span>
          </div>

          <h1 className="font-serif text-3xl sm:text-4xl lg:text-5xl text-neutral-900 font-normal tracking-tight leading-tight">
            {projectTitle}
          </h1>

          <p className="text-base sm:text-lg text-neutral-600 font-light leading-relaxed">
            {project.description || "Dedicated research project and multi-agent inquiry workspace."}
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-2 text-xs font-mono text-neutral-500">
            <span>Lead: {project.createdBy?.name || project.createdBy?.email || "Workspace Owner"}</span>
            <span>·</span>
            <span>{runs.length} {runs.length === 1 ? "Run" : "Runs"}</span>
            <span>·</span>
            <span>{totalSources} {totalSources === 1 ? "Source" : "Sources"}</span>
            <span>·</span>
            <span>{documents.length} Corpus {documents.length === 1 ? "Document" : "Documents"}</span>
          </div>
        </div>
      </header>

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

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-neutral-200">
        {[
          { id: "runs", label: "Research Runs", count: runs.length },
          { id: "docs", label: "Corpus Documents", count: documents.length },
          { id: "overview", label: "Project Overview" },
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-3 text-sm font-medium transition-all border-b-2 flex items-center gap-2 ${active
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
                Launch a new research run or add existing workspace research into this project.
              </p>
              <div className="mt-2 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={openAttachModal}
                  className="px-3.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-neutral-800 text-xs font-medium hover:bg-neutral-50 transition-colors"
                >
                  + Add Existing Research
                </button>
                <Link
                  href={`/research/new?projectId=${projectId}`}
                  className="px-3.5 py-1.5 rounded-lg bg-[#121316] text-white text-xs font-medium hover:bg-neutral-800 transition-colors"
                >
                  + Launch Research
                </Link>
              </div>
            </div>
          ) : (
            runs.map((r) => {
              const isFinished = r.status === "COMPLETED";
              const targetHref = isFinished ? `/reports/${r.id}` : `/research/${r.id}`;

              return (
                <div
                  key={r.id}
                  className="p-6 sm:p-8 hover:bg-neutral-50/50 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-6"
                >
                  <div className="space-y-2 min-w-0">
                    <Link
                      href={targetHref}
                      className="font-serif text-xl text-neutral-900 hover:text-teal-800 transition-colors font-normal block leading-snug"
                    >
                      {r.title || r.question || r.query}
                    </Link>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-neutral-400">
                      <span>{r.sourcesCount || 0} sources</span>
                      <span>·</span>
                      <span>{r.claimsCount || 0} claims</span>
                      <span>·</span>
                      <span className="text-teal-700 font-medium">
                        Confidence: {r.confidence ? `${r.confidence}%` : "--"}
                      </span>
                      <span>·</span>
                      <span>{formatResearchTimestamp(r.createdAt || r.date || r.updatedAt)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-mono font-medium ${isFinished
                          ? "bg-neutral-100 text-neutral-700"
                          : "bg-teal-50 text-teal-800 border border-teal-200/60"
                        }`}
                    >
                      {r.status || "RUNNING"}
                    </span>
                    <Link
                      href={targetHref}
                      className="px-4 py-2 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition-colors shadow-xs"
                    >
                      {isFinished ? "View Dossier" : "Monitor Run"}
                    </Link>
                    <button
                      type="button"
                      onClick={() => setRemoveRunTarget(r)}
                      className="px-3 py-2 rounded-lg border border-neutral-200 bg-white text-xs font-medium text-neutral-600 hover:text-amber-700 hover:border-amber-200 hover:bg-amber-50/60 transition-colors"
                      title="Remove from this project (keeps research in History)"
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteRunTarget(r)}
                      className="p-2 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                      title="Delete research run permanently"
                      aria-label="Delete research run permanently"
                    >
                      <span className="material-symbols-outlined text-[18px]">delete</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Corpus Tab */}
      {activeTab === "docs" && (
        <div className="bg-white p-8 sm:p-10 rounded-2xl border border-neutral-200/80 shadow-xs space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="font-serif text-xl text-neutral-900 font-normal">
              Indexed Corpus Documents ({documents.length})
            </h3>
            <Link
              href="/knowledge-base"
              className="text-xs font-mono text-teal-700 hover:underline font-medium"
            >
              Open Knowledge Base →
            </Link>
          </div>

          {documents.length === 0 ? (
            <p className="text-sm text-neutral-500 font-light">
              No documents have been attached directly to this project yet. Upload documents in Knowledge Base under a research run to index them here.
            </p>
          ) : (
            <div className="divide-y divide-neutral-100 border border-neutral-100 rounded-xl overflow-hidden">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="p-4 flex items-center justify-between gap-4 hover:bg-neutral-50/70 transition-colors"
                >
                  <div className="min-w-0">
                    <span className="text-sm font-medium text-neutral-900 block truncate">
                      {doc.originalName || doc.fileName}
                    </span>
                    <span className="text-xs font-mono text-neutral-400">
                      {doc.status} · {doc.metadata?.totalChunks ?? 0} chunks ·{" "}
                      {formatResearchTimestamp(doc.createdAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDeleteDocTarget(doc)}
                    className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                    title="Delete document"
                  >
                    <span className="material-symbols-outlined text-[18px]">delete</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Overview Tab */}
      {activeTab === "overview" && (
        <div className="bg-white p-8 sm:p-10 rounded-2xl border border-neutral-200/80 shadow-xs space-y-6">
          <h3 className="font-serif text-xl text-neutral-900 font-normal">Project Scope</h3>
          <p className="text-base text-neutral-700 leading-relaxed max-w-3xl">
            {project.description || "No description provided."}
          </p>
          <div className="pt-4 border-t border-neutral-100 flex flex-wrap items-center gap-6 text-xs font-mono text-neutral-500">
            <span>Lead: {project.createdBy?.name || project.createdBy?.email || "Workspace Owner"}</span>
            <span>·</span>
            <span>Created: {formatResearchTimestamp(project.createdAt)}</span>
            <span>·</span>
            <span>{runs.length} Runs · {totalSources} Sources</span>
          </div>
        </div>
      )}

      <ConfirmModal
        open={showDeleteProjectModal}
        title="Delete Research Project?"
        description={`This will permanently delete "${projectTitle}" and all ${runs.length} research run(s) inside it. This action cannot be undone.`}
        confirmLabel="Delete Project"
        loading={deletingProject}
        onCancel={() => setShowDeleteProjectModal(false)}
        onConfirm={handleConfirmDeleteProject}
      />

      <ConfirmModal
        open={Boolean(deleteRunTarget)}
        title="Delete Research Run?"
        description={`This will permanently delete "${deleteRunTarget?.title || deleteRunTarget?.question || "this research run"}" and its reports/evidence.`}
        confirmLabel="Delete Run"
        loading={deletingRun}
        onCancel={() => setDeleteRunTarget(null)}
        onConfirm={handleConfirmDeleteRun}
      />

      <ConfirmModal
        open={Boolean(removeRunTarget)}
        title="Remove Research from Project?"
        description={`This will remove "${removeRunTarget?.title || removeRunTarget?.question || "this research run"}" from "${projectTitle}". The research run and its dossier will remain intact in Research History.`}
        confirmLabel="Remove from Project"
        cancelLabel="Keep in Project"
        variant="warning"
        loading={removingRun}
        onCancel={() => setRemoveRunTarget(null)}
        onConfirm={handleConfirmRemoveRun}
      />

      {showAttachModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full p-7 shadow-2xl border border-neutral-200">
            <h2 className="font-title-sm text-xl font-semibold text-neutral-900 mb-1">
              Add Existing Research to {projectTitle}
            </h2>
            <p className="text-xs text-neutral-500 mb-5 font-light">
              Select workspace research runs to move into this project along with their attached documents.
            </p>

            <form onSubmit={handleConfirmAttachRuns} className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <input
                  type="text"
                  value={attachSearch}
                  onChange={(e) => setAttachSearch(e.target.value)}
                  placeholder="Search research runs..."
                  className="flex-1 px-3.5 py-2 bg-neutral-50 focus:bg-white text-xs text-neutral-900 rounded-xl border border-neutral-200 focus:outline-none focus:border-[#006972]"
                />
                <span className="text-xs font-mono-meta text-[#006972] font-semibold shrink-0">
                  {selectedAttachIds.length} selected
                </span>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-xl border border-neutral-200 divide-y divide-neutral-100 bg-neutral-50/40">
                {loadingWorkspaceRuns ? (
                  <div className="p-6 text-xs text-neutral-400 text-center">
                    Loading available research runs...
                  </div>
                ) : workspaceRuns.length === 0 ? (
                  <div className="p-6 text-xs text-neutral-500 text-center">
                    All existing workspace research runs are already in this project.
                  </div>
                ) : (
                  workspaceRuns
                    .filter((r) => {
                      const q = attachSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (r.title || r.question || "").toLowerCase().includes(q);
                    })
                    .map((r) => {
                      const checked = selectedAttachIds.includes(r.id);
                      return (
                        <label
                          key={r.id}
                          className="p-3.5 flex items-start gap-3 cursor-pointer hover:bg-white transition-colors"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAttachSelection(r.id)}
                            className="mt-0.5 accent-[#006972]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-neutral-900 line-clamp-2">
                              {r.title || r.question}
                            </div>
                            <div className="text-[11px] text-neutral-400 font-mono-meta flex flex-wrap items-center gap-2 mt-1">
                              <span>{r.status}</span>
                              <span>·</span>
                              <span>
                                Currently in:{" "}
                                <strong className="text-neutral-600 font-medium">
                                  {r.project?.isUnassigned
                                    ? "Unassigned"
                                    : r.project?.title || "Workspace"}
                                </strong>
                              </span>
                              <span>·</span>
                              <span>{formatResearchTimestamp(r.createdAt)}</span>
                            </div>
                          </div>
                        </label>
                      );
                    })
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={() => setShowAttachModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-medium text-neutral-600 hover:bg-neutral-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={attachingRuns || selectedAttachIds.length === 0}
                  className="px-5 py-2 rounded-xl bg-[#121316] text-white text-xs font-semibold hover:bg-neutral-800 transition-colors shadow-sm disabled:opacity-50"
                >
                  {attachingRuns
                    ? "Adding..."
                    : `Add to Project${selectedAttachIds.length > 0 ? ` (${selectedAttachIds.length})` : ""}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteDocTarget)}
        title="Delete Corpus Document?"
        description={`Remove "${deleteDocTarget?.originalName || deleteDocTarget?.fileName || "this document"}" from this project?`}
        confirmLabel="Delete Document"
        loading={deletingDoc}
        onCancel={() => setDeleteDocTarget(null)}
        onConfirm={handleConfirmDeleteDoc}
      />
    </div>
  );
}
