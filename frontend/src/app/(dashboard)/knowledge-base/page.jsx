"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import Link from "next/link";
import { knowledgeGraphService } from "../../../services/knowledgeGraphService";
import { documentService } from "../../../services/documentService";
import { researchService } from "../../../services/researchService";
import { projectService } from "../../../services/projectService";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { formatResearchTimestamp } from "../../../lib/utils/dateFormat";
import { sanitizeMarkdownUrl } from "../../../lib/urlSecurity";
import ConfirmModal from "../../../components/ui/ConfirmModal";

const NODE_COLORS = {
  TOPIC: { stroke: "#83f0fd", badge: "bg-[#006972]/15 text-[#006972]", radius: 30 },
  SOURCE: { stroke: "#60a5fa", badge: "bg-sky-50 text-sky-700", radius: 22 },
  CLAIM: { stroke: "#34d399", badge: "bg-emerald-50 text-emerald-700", radius: 20 },
  CONTRADICTED_CLAIM: { stroke: "#f87171", badge: "bg-red-50 text-red-700", radius: 20 },
  CONCEPT: { stroke: "#c084fc", badge: "bg-purple-50 text-purple-700", radius: 22 },
  ENTITY: { stroke: "#fbbf24", badge: "bg-amber-50 text-amber-800", radius: 20 },
  OTHER: { stroke: "#a3a3a3", badge: "bg-neutral-100 text-neutral-700", radius: 20 },
};

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function truncateLabel(text, max = 18) {
  if (!text) return "Node";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Computes clean deterministic 2D coordinates inside a 640x480 SVG viewBox:
 * - TOPIC nodes sit in the center/inner ring
 * - SOURCE, CONCEPT, and CLAIM nodes orbit around their connected center or workspace rings
 */
function computeGraphLayout(nodes, edges) {
  const width = 640;
  const height = 480;
  const cx = width / 2;
  const cy = height / 2;

  if (!nodes || nodes.length === 0) return {};

  const topics = nodes.filter((n) => n.type === "TOPIC");
  const secondary = nodes.filter((n) => n.type !== "TOPIC");
  const positions = {};

  if (topics.length === 1) {
    positions[topics[0].id] = { x: cx, y: cy };
  } else if (topics.length > 1) {
    const innerR = Math.min(110, 45 + topics.length * 16);
    topics.forEach((t, i) => {
      const angle = (2 * Math.PI * i) / topics.length - Math.PI / 2;
      positions[t.id] = {
        x: cx + innerR * Math.cos(angle),
        y: cy + innerR * Math.sin(angle),
      };
    });
  }

  // Group secondary nodes by their first connected topic if available
  const parentTopicByNode = {};
  for (const e of edges || []) {
    if (positions[e.sourceNodeId] && !positions[e.targetNodeId]) {
      parentTopicByNode[e.targetNodeId] = e.sourceNodeId;
    } else if (positions[e.targetNodeId] && !positions[e.sourceNodeId]) {
      parentTopicByNode[e.sourceNodeId] = e.targetNodeId;
    }
  }

  const outerR = topics.length <= 1 ? 175 : 195;
  secondary.forEach((node, idx) => {
    const parentId = parentTopicByNode[node.id];
    if (parentId && topics.length > 1 && positions[parentId]) {
      const pPos = positions[parentId];
      const baseAngle = Math.atan2(pPos.y - cy, pPos.x - cx);
      const spread = ((idx % 7) - 3) * 0.38;
      const localR = 115 + (idx % 2) * 28;
      positions[node.id] = {
        x: Math.max(48, Math.min(width - 48, pPos.x + localR * Math.cos(baseAngle + spread))),
        y: Math.max(44, Math.min(height - 44, pPos.y + localR * Math.sin(baseAngle + spread))),
      };
    } else {
      const angle = (2 * Math.PI * idx) / Math.max(1, secondary.length) - Math.PI / 2;
      const ringOffset = (idx % 2 === 0 ? 1 : 0.78) * outerR;
      positions[node.id] = {
        x: Math.max(48, Math.min(width - 48, cx + ringOffset * Math.cos(angle))),
        y: Math.max(44, Math.min(height - 44, cy + ringOffset * Math.sin(angle))),
      };
    }
  });

  return positions;
}

export default function KnowledgeBasePage() {
  const { currentWorkspace } = useWorkspace();
  const fileInputRef = useRef(null);

  const [filterType, setFilterType] = useState("all");
  const [scopeMode, setScopeMode] = useState("project"); // "project" | "individual"
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [selectedProjectRunId, setSelectedProjectRunId] = useState("all");
  const [runs, setRuns] = useState([]);
  const [selectedIndividualRunId, setSelectedIndividualRunId] = useState("");
  const [metaLoaded, setMetaLoaded] = useState(false);

  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [graphSearchQuery, setGraphSearchQuery] = useState("");

  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [selectedNodeDetail, setSelectedNodeDetail] = useState(null);

  const [loadingGraph, setLoadingGraph] = useState(true);
  const [syncingRuns, setSyncingRuns] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text: string }
  const [deleteDocTarget, setDeleteDocTarget] = useState(null);
  const [deletingDoc, setDeletingDoc] = useState(false);

  const workspaceId =
    currentWorkspace?.id && currentWorkspace.id !== "ws_default_01"
      ? currentWorkspace.id
      : undefined;

  const projectRuns = useMemo(
    () => runs.filter((r) => r.projectId === selectedProjectId),
    [runs, selectedProjectId]
  );

  const activeProjectId =
    scopeMode === "project" && selectedProjectId ? selectedProjectId : undefined;

  const activeRunId =
    scopeMode === "individual"
      ? selectedIndividualRunId || undefined
      : selectedProjectRunId && selectedProjectRunId !== "all"
      ? selectedProjectRunId
      : undefined;

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [projects, activeProjectId]
  );

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) || null,
    [runs, activeRunId]
  );

  useEffect(() => {
    let active = true;
    const params =
      typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const urlProjectId = params?.get("projectId") || "";
    const urlRunId = params?.get("runId") || "";

    async function loadScopeOptions() {
      setMetaLoaded(false);
      const [projRes, runsRes] = await Promise.allSettled([
        projectService.list(workspaceId),
        researchService.listRuns({ limit: 100 }),
      ]);

      if (!active) return;

      const projList =
        projRes.status === "fulfilled" && Array.isArray(projRes.value) ? projRes.value : [];
      const runList =
        runsRes.status === "fulfilled" && Array.isArray(runsRes.value?.data)
          ? runsRes.value.data
          : [];

      setProjects(projList);
      setRuns(runList);

      const matchedUrlProject = urlProjectId
        ? projList.find((p) => p.id === urlProjectId)
        : null;
      const matchedUrlRun = urlRunId ? runList.find((r) => r.id === urlRunId) : null;

      if (matchedUrlProject) {
        setScopeMode("project");
        setSelectedProjectId(matchedUrlProject.id);
        setSelectedProjectRunId(
          matchedUrlRun && matchedUrlRun.projectId === matchedUrlProject.id
            ? matchedUrlRun.id
            : "all"
        );
        setSelectedIndividualRunId(matchedUrlRun?.id || runList[0]?.id || "");
      } else if (urlRunId) {
        setScopeMode("individual");
        setSelectedIndividualRunId(urlRunId);
        setSelectedProjectId(projList[0]?.id || "");
        setSelectedProjectRunId("all");
      } else if (projList.length > 0) {
        setScopeMode("project");
        setSelectedProjectId(projList[0].id);
        setSelectedProjectRunId("all");
        setSelectedIndividualRunId(runList[0]?.id || "");
      } else if (runList.length > 0) {
        setScopeMode("individual");
        setSelectedIndividualRunId(runList[0].id);
        setSelectedProjectId("");
        setSelectedProjectRunId("all");
      } else {
        setScopeMode("project");
        setSelectedProjectId("");
        setSelectedProjectRunId("all");
        setSelectedIndividualRunId("");
      }

      setMetaLoaded(true);
    }

    loadScopeOptions();
    return () => {
      active = false;
    };
  }, [workspaceId]);

  const loadKnowledgeBase = useCallback(async () => {
    if (!metaLoaded) return;

    if (!activeRunId && !activeProjectId) {
      setNodes([]);
      setEdges([]);
      setDocuments([]);
      setSelectedNodeId(null);
      setLoadingGraph(false);
      return;
    }

    setLoadingGraph(true);
    try {
      const [snapshotRes, docsRes] = await Promise.allSettled([
        knowledgeGraphService.getSnapshot({
          workspaceId,
          ...(activeRunId ? { runId: activeRunId } : { projectId: activeProjectId }),
          type: filterType === "all" ? undefined : filterType,
          limit: 60,
        }),
        documentService.list({
          workspaceId,
          ...(activeRunId ? { runId: activeRunId } : { projectId: activeProjectId }),
          limit: 50,
        }),
      ]);

      if (snapshotRes.status === "fulfilled" && snapshotRes.value) {
        const fetchedNodes = snapshotRes.value.nodes || [];
        const fetchedEdges = snapshotRes.value.edges || [];
        setNodes(fetchedNodes);
        setEdges(fetchedEdges);
        setSelectedNodeId((prev) =>
          prev && fetchedNodes.some((n) => n.id === prev)
            ? prev
            : fetchedNodes[0]?.id || null
        );
      }

      if (docsRes.status === "fulfilled") {
        setDocuments(Array.isArray(docsRes.value) ? docsRes.value : []);
      }
    } catch (err) {
      console.warn("Knowledge Base load error:", err);
    } finally {
      setLoadingGraph(false);
    }
  }, [metaLoaded, workspaceId, activeRunId, activeProjectId, filterType]);

  useEffect(() => {
    loadKnowledgeBase();
  }, [loadKnowledgeBase]);

  // Fetch detailed incoming/outgoing edges whenever selectedNodeId changes
  useEffect(() => {
    if (!selectedNodeId) {
      setSelectedNodeDetail(null);
      return;
    }
    let active = true;
    knowledgeGraphService
      .getNode(selectedNodeId)
      .then((detail) => {
        if (active && detail) setSelectedNodeDetail(detail);
      })
      .catch(() => {
        const fallback = nodes.find((n) => n.id === selectedNodeId) || null;
        if (active) setSelectedNodeDetail(fallback);
      });
    return () => {
      active = false;
    };
  }, [selectedNodeId, nodes]);

  const handleSyncCompleted = async () => {
    if (!activeRunId && !activeProjectId) return;
    setSyncingRuns(true);
    setNotice(null);
    try {
      if (activeRunId) {
        const res = await knowledgeGraphService.populateFromRun(activeRunId);
        setNotice({
          type: "success",
          text: `Synced "${truncateLabel(selectedRun?.question || "Selected Research", 48)}" (${res?.nodes_count || 0} nodes, ${res?.edges_count || 0} edges).`,
        });
      } else if (activeProjectId) {
        const res = await knowledgeGraphService.syncCompleted(workspaceId, activeProjectId);
        const projName = selectedProject?.title || selectedProject?.name || "Selected Project";
        setNotice({
          type: "success",
          text: `Synced ${res?.syncedRuns || 0} completed run(s) in "${truncateLabel(projName, 40)}" (${res?.totalNodes || 0} nodes, ${res?.totalEdges || 0} edges).`,
        });
      }
      await loadKnowledgeBase();
    } catch (err) {
      setNotice({
        type: "error",
        text: err?.message || "Failed to sync research Knowledge Graph.",
      });
    } finally {
      setSyncingRuns(false);
    }
  };

  const handleFileSelected = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    if (!activeRunId && !activeProjectId) {
      setNotice({
        type: "error",
        text: "Select a project or individual research run before uploading documents.",
      });
      return;
    }

    if (file.size > 6 * 1024 * 1024) {
      setNotice({ type: "error", text: "Maximum supported file size is 6 MB." });
      return;
    }

    setUploadingDoc(true);
    setNotice(null);
    try {
      const uploaded = await documentService.uploadFile({
        workspaceId,
        projectId: !activeRunId ? activeProjectId : undefined,
        runId: activeRunId,
        file,
      });
      const scopeLabel = selectedRun
        ? `"${truncateLabel(selectedRun.question || "Selected Research", 38)}"`
        : `"${truncateLabel(selectedProject?.title || selectedProject?.name || "Selected Project", 38)}"`;
      setNotice({
        type: "success",
        text: `Indexed "${uploaded.originalName || file.name}" (${uploaded.metadata?.totalChunks || 0} vector chunks) into ${scopeLabel}.`,
      });
      await loadKnowledgeBase();
    } catch (err) {
      setNotice({
        type: "error",
        text: err?.message || `Failed to upload & index "${file.name}".`,
      });
    } finally {
      setUploadingDoc(false);
    }
  };

  const confirmDeleteDoc = async () => {
    if (!deleteDocTarget) return;
    setDeletingDoc(true);
    try {
      await documentService.delete(deleteDocTarget.id);
      setDocuments((prev) => prev.filter((d) => d.id !== deleteDocTarget.id));
      setDeleteDocTarget(null);
    } catch (err) {
      setNotice({ type: "error", text: err?.message || "Failed to delete document." });
    } finally {
      setDeletingDoc(false);
    }
  };

  const handleSemanticGraphSearch = async (e) => {
    e.preventDefault();
    const q = graphSearchQuery.trim();
    if (!q) {
      await loadKnowledgeBase();
      return;
    }
    setLoadingGraph(true);
    try {
      const matched = await knowledgeGraphService.search(
        q,
        workspaceId,
        35,
        activeRunId,
        !activeRunId ? activeProjectId : undefined
      );
      if (Array.isArray(matched) && matched.length > 0) {
        setNodes(matched);
        setSelectedNodeId(matched[0].id);
      } else {
        setNodes([]);
        setSelectedNodeId(null);
      }
    } catch {
      await loadKnowledgeBase();
    } finally {
      setLoadingGraph(false);
    }
  };

  const visibleNodes = useMemo(() => {
    const topics = nodes.filter((n) => n.type === "TOPIC");
    const sources = nodes.filter((n) => n.type === "SOURCE");
    const rest = nodes.filter((n) => n.type !== "TOPIC" && n.type !== "SOURCE");
    return [...topics, ...sources, ...rest].slice(0, 48);
  }, [nodes]);
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () =>
      edges.filter(
        (e) => visibleNodeIds.has(e.sourceNodeId) && visibleNodeIds.has(e.targetNodeId)
      ),
    [edges, visibleNodeIds]
  );

  const positions = useMemo(
    () => computeGraphLayout(visibleNodes, visibleEdges),
    [visibleNodes, visibleEdges]
  );

  const filteredDocuments = useMemo(
    () =>
      documents.filter((d) =>
        (d.originalName || d.fileName || "")
          .toLowerCase()
          .includes(docSearchQuery.toLowerCase())
      ),
    [documents, docSearchQuery]
  );

  const activeNode =
    selectedNodeDetail || nodes.find((n) => n.id === selectedNodeId) || null;

  const connectedEdgesList = useMemo(() => {
    if (!activeNode) return [];
    const outgoing = (activeNode.outgoingEdges || []).map((e) => ({
      id: e.id,
      relation: e.relationship,
      targetId: e.targetNode?.id || e.targetNodeId,
      targetName: e.targetNode?.name || "Target Node",
      targetType: e.targetNode?.type || "CONCEPT",
      direction: "out",
    }));
    const incoming = (activeNode.incomingEdges || []).map((e) => ({
      id: e.id,
      relation: e.relationship,
      targetId: e.sourceNode?.id || e.sourceNodeId,
      targetName: e.sourceNode?.name || "Source Node",
      targetType: e.sourceNode?.type || "SOURCE",
      direction: "in",
    }));
    if (outgoing.length > 0 || incoming.length > 0) {
      return [...outgoing, ...incoming];
    }
    return edges
      .filter((e) => e.sourceNodeId === activeNode.id || e.targetNodeId === activeNode.id)
      .map((e) => {
        const isOut = e.sourceNodeId === activeNode.id;
        return {
          id: e.id,
          relation: e.relationship,
          targetId: isOut ? e.targetNodeId : e.sourceNodeId,
          targetName: isOut ? e.targetNode?.name : e.sourceNode?.name,
          targetType: isOut ? e.targetNode?.type : e.sourceNode?.type,
          direction: isOut ? "out" : "in",
        };
      });
  }, [activeNode, edges]);

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Title & Actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Knowledge Base
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Verified topological graph connecting research topics, extracted claims, primary sources, and RAG documents.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex bg-neutral-100 p-1 rounded-xl border border-neutral-200">
            {[
              { id: "all", label: "All" },
              { id: "TOPIC", label: "Topics" },
              { id: "SOURCE", label: "Sources" },
              { id: "CLAIM", label: "Claims" },
              { id: "CONCEPT", label: "Concepts" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                className={`px-3 py-1 rounded-lg text-xs font-medium uppercase tracking-wider transition-all ${
                  filterType === tab.id
                    ? "bg-white text-neutral-900 shadow-sm"
                    : "text-neutral-500 hover:text-neutral-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={syncingRuns || (!activeRunId && !activeProjectId)}
            onClick={handleSyncCompleted}
            className="px-3.5 py-2 bg-white border border-neutral-200 text-neutral-700 rounded-xl text-xs font-medium hover:bg-neutral-50 transition-colors shadow-xs flex items-center gap-1.5 disabled:opacity-60"
            title={
              activeRunId
                ? "Populate graph nodes & edges for the selected research run"
                : "Populate graph nodes & edges from completed runs in the selected project"
            }
          >
            <span className={`material-symbols-outlined text-[15px] ${syncingRuns ? "animate-spin" : ""}`}>
              sync
            </span>
            <span>{syncingRuns ? "Syncing..." : activeRunId ? "Sync Run" : "Sync Project"}</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.md,.txt,.json,.csv"
            onChange={handleFileSelected}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploadingDoc || (!activeRunId && !activeProjectId)}
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 bg-[#121316] text-white rounded-xl text-xs font-medium hover:bg-neutral-800 transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-60"
            title={
              selectedRun
                ? `Upload & index document specifically for "${truncateLabel(selectedRun.question, 40)}"`
                : selectedProject
                ? `Upload & index document into project "${truncateLabel(selectedProject.title || selectedProject.name, 40)}"`
                : "Select a project or research run to upload documents"
            }
          >
            <span className="material-symbols-outlined text-[15px]">
              {uploadingDoc ? "hourglass_top" : "upload_file"}
            </span>
            <span>{uploadingDoc ? "Indexing..." : "Upload Document"}</span>
          </button>
        </div>
      </div>

      {/* Project & Individual Research Scope Bar */}
      <div className="bg-white rounded-2xl border border-neutral-200/70 px-5 py-3.5 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0 flex-1">
          {/* Scope Switcher */}
          <div className="flex bg-neutral-100 p-1 rounded-xl border border-neutral-200 shrink-0">
            <button
              type="button"
              onClick={() => {
                setScopeMode("project");
                if (!selectedProjectId && projects.length > 0) {
                  setSelectedProjectId(projects[0].id);
                }
                setSelectedProjectRunId("all");
                setGraphSearchQuery("");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                scopeMode === "project"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              By Project
            </button>
            <button
              type="button"
              onClick={() => {
                setScopeMode("individual");
                if (!selectedIndividualRunId && runs.length > 0) {
                  setSelectedIndividualRunId(activeRunId || runs[0].id);
                }
                setGraphSearchQuery("");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                scopeMode === "individual"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              Individual Research
            </button>
          </div>

          {scopeMode === "project" ? (
            <div className="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
              <select
                aria-label="Select project"
                value={selectedProjectId}
                onChange={(e) => {
                  setSelectedProjectId(e.target.value);
                  setSelectedProjectRunId("all");
                  setGraphSearchQuery("");
                }}
                disabled={projects.length === 0}
                className="w-full sm:w-auto sm:min-w-[220px] sm:max-w-xs px-3 py-1.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-900 font-medium focus:outline-none focus:border-[#006972] disabled:opacity-60"
              >
                {projects.length === 0 ? (
                  <option value="">No projects created yet</option>
                ) : (
                  projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {truncateLabel(p.title || p.name || "Untitled Project", 44)} (
                      {p.runsCount ?? 0} runs)
                    </option>
                  ))
                )}
              </select>

              {projects.length > 0 && (
                <select
                  aria-label="Visualize entire project or individual research inside project"
                  value={selectedProjectRunId}
                  onChange={(e) => {
                    setSelectedProjectRunId(e.target.value);
                    setGraphSearchQuery("");
                  }}
                  className="w-full sm:w-auto sm:min-w-[260px] sm:max-w-md px-3 py-1.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-900 font-medium focus:outline-none focus:border-[#006972]"
                >
                  <option value="all">
                    All Research in Project ({projectRuns.length}{" "}
                    {projectRuns.length === 1 ? "run" : "runs"})
                  </option>
                  {projectRuns.map((run) => (
                    <option key={run.id} value={run.id}>
                      [{run.status}] {truncateLabel(run.question || run.title || "Untitled Research", 64)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <select
                aria-label="Select individual research run"
                value={selectedIndividualRunId}
                onChange={(e) => {
                  setSelectedIndividualRunId(e.target.value);
                  setGraphSearchQuery("");
                }}
                disabled={runs.length === 0}
                className="w-full sm:max-w-xl px-3 py-1.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-900 font-medium focus:outline-none focus:border-[#006972] disabled:opacity-60"
              >
                {runs.length === 0 ? (
                  <option value="">No research runs available</option>
                ) : (
                  runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      [{run.status}] {truncateLabel(run.question || run.title || "Untitled Research", 64)} ·{" "}
                      {run.project?.isUnassigned
                        ? "Unallocated"
                        : run.project?.title || "Project"}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeRunId ? (
            <>
              <span className="text-[11px] px-2.5 py-1 rounded-full bg-[#006972]/10 text-[#006972] font-medium">
                Scoped to single research
              </span>
              {scopeMode === "project" && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedProjectRunId("all");
                    setGraphSearchQuery("");
                  }}
                  className="text-[11px] font-medium text-neutral-500 hover:text-neutral-900 px-2 py-1 rounded-lg hover:bg-neutral-100 transition-colors"
                >
                  Back to Full Project
                </button>
              )}
            </>
          ) : activeProjectId ? (
            <span className="text-[11px] px-2.5 py-1 rounded-full bg-[#006972]/10 text-[#006972] font-medium">
              Scoped to project
            </span>
          ) : (
            <span className="text-[11px] text-neutral-400">
              Create a project or run research to build a knowledge graph
            </span>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between ${
            notice.type === "error"
              ? "bg-red-50 border-red-200 text-red-700"
              : "bg-teal-50 border-teal-200 text-teal-900"
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Main Graph Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Real Document Corpus (3 cols) */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-xs font-semibold text-neutral-900">Document Corpus</span>
            <span className="text-[11px] font-mono-meta text-neutral-400">
              {documents.length} Indexed
            </span>
          </div>

          <div className="relative">
            <span className="material-symbols-outlined absolute left-3 top-2.5 text-[16px] text-neutral-400">
              search
            </span>
            <input
              value={docSearchQuery}
              onChange={(e) => setDocSearchQuery(e.target.value)}
              placeholder="Search uploaded files..."
              className="w-full pl-9 pr-3 py-2 bg-neutral-50 rounded-xl border border-neutral-200 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972]"
            />
          </div>

          <div className="flex flex-col gap-2 pt-1 max-h-[420px] overflow-y-auto pr-1">
            {filteredDocuments.length === 0 ? (
              <div className="py-8 text-center space-y-2">
                <span className="material-symbols-outlined text-2xl text-neutral-300 block">
                  description
                </span>
                <p className="text-xs text-neutral-400 font-light">
                  {documents.length === 0
                    ? activeRunId
                      ? "No documents uploaded for this research run yet. Upload PDF, DOCX, Markdown, or TXT files above to scope them here."
                      : activeProjectId
                      ? "No documents attached to this project yet. Upload PDF, DOCX, Markdown, or TXT files above to index them into this project."
                      : "Select a project or research run to view or upload documents."
                    : "No matching documents found."}
                </p>
              </div>
            ) : (
              filteredDocuments.map((doc) => {
                const name = doc.originalName || doc.fileName || "Document";
                const chunks = doc.metadata?.totalChunks;
                return (
                  <div
                    key={doc.id}
                    className="p-3.5 rounded-xl bg-neutral-50/80 hover:bg-neutral-100/70 border border-neutral-100 transition-colors flex flex-col gap-1.5 group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-neutral-900 break-words leading-snug">
                        {name}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDeleteDocTarget(doc)}
                        className="text-neutral-300 hover:text-red-600 transition-colors shrink-0"
                        title="Remove document"
                      >
                        <span className="material-symbols-outlined text-[15px]">delete</span>
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-neutral-400">
                      <span>{formatBytes(doc.fileSize)} · {doc.status}</span>
                      <span className="font-mono-meta text-[#006972]">
                        {chunks != null ? `${chunks} chunks` : "RAG Ready"}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Center: Dynamic Graph Canvas (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-100">
            <div>
              <span className="text-xs font-semibold text-neutral-900 block">
                Topological Graph View
              </span>
              <span className="text-[11px] font-mono-meta text-neutral-400">
                {visibleNodes.length} Nodes · {visibleEdges.length} Relationships
              </span>
            </div>

            <form onSubmit={handleSemanticGraphSearch} className="flex items-center gap-1.5">
              <input
                value={graphSearchQuery}
                onChange={(e) => setGraphSearchQuery(e.target.value)}
                placeholder="Semantic graph search..."
                className="px-3 py-1.5 bg-neutral-50 rounded-lg border border-neutral-200 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972] w-44"
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-neutral-900 text-white text-xs hover:bg-neutral-800 transition-colors"
              >
                Search
              </button>
              {graphSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setGraphSearchQuery("");
                    loadKnowledgeBase();
                  }}
                  className="px-2 py-1.5 rounded-lg border border-neutral-200 text-xs text-neutral-600 hover:bg-neutral-50"
                >
                  Reset
                </button>
              )}
            </form>
          </div>

          {/* Interactive SVG Canvas */}
          <div className="relative w-full h-[520px] bg-[#121316] rounded-xl overflow-hidden flex items-center justify-center p-2 shadow-inner">
            {loadingGraph ? (
              <div className="flex flex-col items-center gap-3 text-neutral-400">
                <div className="w-7 h-7 border-2 border-neutral-700 border-t-[#83f0fd] rounded-full animate-spin" />
                <span className="text-xs font-mono">Loading Knowledge Graph...</span>
              </div>
            ) : visibleNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-center px-6 gap-4 max-w-sm">
                <span className="material-symbols-outlined text-4xl text-neutral-500">hub</span>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-white">No Knowledge Nodes Indexed Yet</p>
                  <p className="text-xs text-neutral-400 font-light leading-relaxed">
                    {activeRunId
                      ? "Sync this research run or upload a document while it is selected to populate its dedicated graph."
                      : activeProjectId
                      ? "Add research runs to this project, sync completed runs, or upload project documents to populate its knowledge graph."
                      : "Create a project or run a research inquiry first to visualize its knowledge graph."}
                  </p>
                </div>
                {(activeRunId || activeProjectId) ? (
                  <button
                    type="button"
                    disabled={syncingRuns}
                    onClick={handleSyncCompleted}
                    className="px-4 py-2 rounded-lg bg-[#006972] hover:bg-[#00555d] text-white text-xs font-medium transition-colors"
                  >
                    {syncingRuns ? "Syncing..." : activeRunId ? "Sync Selected Run" : "Sync Project Runs"}
                  </button>
                ) : (
                  <Link
                    href="/projects"
                    className="px-4 py-2 rounded-lg bg-[#006972] hover:bg-[#00555d] text-white text-xs font-medium transition-colors"
                  >
                    Go to Projects
                  </Link>
                )}
              </div>
            ) : (
              <svg className="w-full h-full" viewBox="0 0 640 480" fill="none">
                <defs>
                  <pattern id="kbGrid" width="32" height="32" patternUnits="userSpaceOnUse">
                    <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill="url(#kbGrid)" />

                {/* Edges */}
                {visibleEdges.map((edge) => {
                  const src = positions[edge.sourceNodeId];
                  const tgt = positions[edge.targetNodeId];
                  if (!src || !tgt) return null;
                  const isHighlighted =
                    selectedNodeId &&
                    (edge.sourceNodeId === selectedNodeId || edge.targetNodeId === selectedNodeId);
                  const isConflict = edge.relationship === "CONTRADICTS";
                  return (
                    <line
                      key={edge.id}
                      x1={src.x}
                      y1={src.y}
                      x2={tgt.x}
                      y2={tgt.y}
                      stroke={isConflict ? "#f87171" : "#83f0fd"}
                      strokeWidth={isHighlighted ? 2 : 1}
                      strokeOpacity={selectedNodeId ? (isHighlighted ? 0.85 : 0.14) : 0.35}
                    />
                  );
                })}

                {/* Nodes */}
                {visibleNodes.map((node) => {
                  const pos = positions[node.id];
                  if (!pos) return null;
                  const isSelected = node.id === selectedNodeId;
                  const isContradicted = node.metadata?.status === "CONTRADICTED";
                  const styleKey = isContradicted ? "CONTRADICTED_CLAIM" : node.type;
                  const style = NODE_COLORS[styleKey] || NODE_COLORS.OTHER;

                  return (
                    <g
                      key={node.id}
                      transform={`translate(${pos.x}, ${pos.y})`}
                      className="cursor-pointer"
                      onClick={() => setSelectedNodeId(node.id)}
                    >
                      {isSelected && (
                        <circle
                          cx="0"
                          cy="0"
                          r={style.radius + 7}
                          fill="none"
                          stroke={style.stroke}
                          strokeWidth="1.2"
                          opacity="0.45"
                        />
                      )}
                      <circle
                        cx="0"
                        cy="0"
                        r={style.radius}
                        fill="#1b1c20"
                        stroke={style.stroke}
                        strokeWidth={isSelected ? 2.5 : 1.5}
                      />
                      <text
                        x="0"
                        y={node.type === "TOPIC" ? "-3" : "3"}
                        fill="#ffffff"
                        fontSize={node.type === "TOPIC" ? "9.5" : "8.5"}
                        fontWeight={node.type === "TOPIC" ? "bold" : "normal"}
                        textAnchor="middle"
                      >
                        {truncateLabel(node.name, node.type === "TOPIC" ? 16 : 13)}
                      </text>
                      {node.type === "TOPIC" && (
                        <text
                          x="0"
                          y="11"
                          fill="#83f0fd"
                          fontSize="7.5"
                          textAnchor="middle"
                          fontFamily="monospace"
                        >
                          TOPIC
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>

        {/* Right Column: Live Entity Inspector (3 cols) */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-xs font-semibold text-neutral-900">Entity Inspector</span>
            {activeNode && (
              <span
                className={`text-[10px] font-mono-meta uppercase tracking-wider px-2 py-0.5 rounded-full ${
                  (NODE_COLORS[activeNode.type] || NODE_COLORS.OTHER).badge
                }`}
              >
                {activeNode.type}
              </span>
            )}
          </div>

          {activeNode ? (
            <>
              <div>
                <h3 className="font-title-sm text-base font-semibold text-neutral-900 leading-snug break-words">
                  {activeNode.name}
                </h3>
                <span className="text-[11px] font-mono-meta text-neutral-400 block mt-1">
                  Indexed {formatResearchTimestamp(activeNode.createdAt)}
                </span>
                {activeNode.description && (
                  <p className="text-xs text-neutral-600 mt-3 leading-relaxed font-light break-words">
                    {activeNode.description}
                  </p>
                )}
              </div>

              {/* Metadata & Links */}
              <div className="pt-4 border-t border-neutral-100 flex flex-col gap-2">
                <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                  Properties
                </span>
                {activeNode.metadata?.status && (
                  <div className="flex justify-between items-center text-xs py-1">
                    <span className="text-neutral-500">Status</span>
                    <span className="font-medium text-neutral-900 font-mono-meta text-[11px]">
                      {activeNode.metadata.status}
                    </span>
                  </div>
                )}
                {activeNode.metadata?.confidence != null && (
                  <div className="flex justify-between items-center text-xs py-1">
                    <span className="text-neutral-500">Confidence</span>
                    <span className="font-medium text-[#006972] font-mono-meta text-[11px]">
                      {Math.round(
                        activeNode.metadata.confidence <= 1
                          ? activeNode.metadata.confidence * 100
                          : activeNode.metadata.confidence
                      )}
                      %
                    </span>
                  </div>
                )}
                {activeNode.embeddingModel && (
                  <div className="flex justify-between items-center text-xs py-1">
                    <span className="text-neutral-500">Vector Model</span>
                    <span className="font-medium text-neutral-800 font-mono-meta text-[10px] truncate max-w-[140px]">
                      {activeNode.embeddingModel}
                    </span>
                  </div>
                )}
                {activeNode.metadata?.url && (() => {
                  const safeUrl = sanitizeMarkdownUrl(activeNode.metadata.url);
                  return safeUrl && safeUrl !== "#" ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-mono text-[#006972] hover:underline truncate pt-1"
                    >
                      {activeNode.metadata.url} ↗
                    </a>
                  ) : (
                    <span className="text-xs font-mono text-neutral-500 truncate pt-1">
                      {activeNode.metadata.url}
                    </span>
                  );
                })()}
                {activeNode.metadata?.runId && (
                  <Link
                    href={`/reports/${activeNode.metadata.runId}`}
                    className="text-xs font-medium text-[#006972] hover:underline pt-1"
                  >
                    Open Research Dossier →
                  </Link>
                )}
              </div>

              {/* Connected Edges */}
              <div className="pt-4 border-t border-neutral-100 flex flex-col gap-2">
                <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                  Connected Relationships ({connectedEdgesList.length})
                </span>
                <div className="flex flex-col gap-2 max-h-56 overflow-y-auto pr-1">
                  {connectedEdgesList.length === 0 ? (
                    <span className="text-xs text-neutral-400 italic">No linked edges found.</span>
                  ) : (
                    connectedEdgesList.map((edge) => (
                      <button
                        key={edge.id}
                        type="button"
                        onClick={() => edge.targetId && setSelectedNodeId(edge.targetId)}
                        className="w-full text-left p-2.5 rounded-lg bg-neutral-50 hover:bg-neutral-100 text-xs flex flex-col transition-colors border border-neutral-100"
                      >
                        <span className="text-[10px] font-mono-meta text-[#006972] uppercase">
                          {edge.direction === "out" ? "→" : "←"} {edge.relation}
                        </span>
                        <span className="font-medium text-neutral-800 line-clamp-2 leading-snug">
                          {edge.targetName}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-neutral-400 font-light">
              Select any node on the graph canvas to inspect its empirical properties and relationships.
            </p>
          )}
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteDocTarget)}
        title="Delete Indexed Document"
        description="Remove this document from the workspace corpus? Uploaded metadata will be removed."
        itemLabel={deleteDocTarget?.originalName || deleteDocTarget?.fileName || ""}
        confirmLabel="Delete Document"
        cancelLabel="Keep Document"
        variant="danger"
        loading={deletingDoc}
        onConfirm={confirmDeleteDoc}
        onCancel={() => !deletingDoc && setDeleteDocTarget(null)}
      />
    </div>
  );
}
