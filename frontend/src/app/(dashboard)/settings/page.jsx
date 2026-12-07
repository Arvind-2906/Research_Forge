"use client";

import React, { useState, useEffect } from "react";
import { useAuth } from "../../../context/AuthContext";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { workspaceService } from "../../../services/workspaceService";

const FALLBACK_CATALOG = {
  providers: { groq: true, huggingface: true },
  defaults: {
    primary_model: "openai/gpt-oss-120b",
    lightweight_model: "openai/gpt-oss-20b",
    extraction_model: "openai/gpt-oss-20b",
    embedding_model: "BAAI/bge-small-en-v1.5",
    embedding_dimension: 384,
  },
  available_llm_models: [
    { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Groq Primary Reasoning)", provider: "Groq", tier: "primary" },
    { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (Groq Fast & Structured)", provider: "Groq", tier: "lightweight" },
    { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile (Groq)", provider: "Groq", tier: "primary" },
    { id: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant (Groq)", provider: "Groq", tier: "lightweight" },
    { id: "qwen/qwen3-32b", label: "Qwen 3 32B (Groq Reasoning)", provider: "Groq", tier: "primary" },
  ],
  embedding_models: [
    { id: "BAAI/bge-small-en-v1.5", label: "BAAI/bge-small-en-v1.5 (384-d pgvector)", provider: "Hugging Face / FastEmbed", dimension: 384 },
  ],
};

export default function SettingsPage() {
  const { user } = useAuth();
  const { currentWorkspace, updateWorkspace } = useWorkspace();

  const [activeSection, setActiveSection] = useState("ai-preferences");
  const [saveStatus, setSaveStatus] = useState("idle"); // idle | saving | saved | error
  const [saveError, setSaveError] = useState("");
  const [catalog, setCatalog] = useState(FALLBACK_CATALOG);

  // Model routing settings backed by real AI Engine defaults & workspace settings
  const [verifierModel, setVerifierModel] = useState("openai/gpt-oss-20b");
  const [ingestionModel, setIngestionModel] = useState("openai/gpt-oss-20b");
  const [synthesizerModel, setSynthesizerModel] = useState("openai/gpt-oss-120b");
  const [failoverEnabled, setFailoverEnabled] = useState(true);

  // Epistemic defaults
  const [consensusThreshold, setConsensusThreshold] = useState(85);
  const [contradictionGate, setContradictionGate] = useState("autonomous");

  // Workspace Members & Role Assignment
  const [members, setMembers] = useState([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState("");
  const [membersSuccess, setMembersSuccess] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MEMBER");
  const [inviteLoading, setInviteLoading] = useState(false);
  const [updatingMemberId, setUpdatingMemberId] = useState(null);

  // Load live model catalog from backend AI Engine
  useEffect(() => {
    let active = true;
    workspaceService
      .getModelCatalog()
      .then((data) => {
        if (active && data?.defaults) {
          setCatalog(data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Hydrate saved workspace settings or active AI engine defaults
  useEffect(() => {
    const wsSettings = currentWorkspace?.settings || {};
    const validIds = new Set((catalog.available_llm_models || []).map((m) => m.id));
    const defPrimary = catalog.defaults?.primary_model || "openai/gpt-oss-120b";
    const defLight = catalog.defaults?.lightweight_model || "openai/gpt-oss-20b";
    const defExtract = catalog.defaults?.extraction_model || defLight;

    setVerifierModel(validIds.has(wsSettings.verifierModel) ? wsSettings.verifierModel : defLight);
    setIngestionModel(validIds.has(wsSettings.ingestionModel) ? wsSettings.ingestionModel : defExtract);
    setSynthesizerModel(validIds.has(wsSettings.synthesizerModel) ? wsSettings.synthesizerModel : defPrimary);
    setFailoverEnabled(wsSettings.failoverEnabled !== undefined ? Boolean(wsSettings.failoverEnabled) : true);
    setConsensusThreshold(
      typeof wsSettings.consensusThreshold === "number" ? wsSettings.consensusThreshold : 85
    );
    setContradictionGate(wsSettings.contradictionGate || "autonomous");
  }, [currentWorkspace?.id, currentWorkspace?.settings, catalog]);

  const handleSave = async () => {
    setSaveStatus("saving");
    setSaveError("");
    try {
      if (!currentWorkspace?.id || currentWorkspace.id === "ws_default_01") {
        throw new Error("Workspace settings are not ready yet. Please refresh and try again.");
      }

      await updateWorkspace(currentWorkspace.id, {
        settings: {
          ...(currentWorkspace?.settings || {}),
          consensusThreshold,
          contradictionGate,
          verifierModel,
          ingestionModel,
          synthesizerModel,
          failoverEnabled,
        },
      });
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2500);
    } catch (err) {
      console.warn("Could not persist workspace settings:", err);
      setSaveError(err?.message || "Failed to persist workspace settings.");
      setSaveStatus("error");
      setTimeout(() => setSaveStatus("idle"), 3500);
    }
  };

  // Fetch workspace members when Workspace Members tab is open or workspace changes
  const fetchMembers = async (wsId) => {
    if (!wsId || wsId === "ws_default_01") return;
    setMembersLoading(true);
    setMembersError("");
    try {
      const list = await workspaceService.listMembers(wsId);
      setMembers(Array.isArray(list) ? list : []);
    } catch (err) {
      setMembersError(err?.message || "Failed to load workspace members.");
    } finally {
      setMembersLoading(false);
    }
  };

  useEffect(() => {
    if (activeSection === "team-roles" && currentWorkspace?.id && currentWorkspace.id !== "ws_default_01") {
      fetchMembers(currentWorkspace.id);
    }
  }, [activeSection, currentWorkspace?.id]);

  const myMemberRecord = members.find((m) => m.userId === user?.id || m.user?.id === user?.id);
  const currentUserRole =
    (currentWorkspace?.ownerId && user?.id && currentWorkspace.ownerId === user.id)
      ? "OWNER"
      : myMemberRecord?.role || currentWorkspace?.currentUserRole || currentWorkspace?.role || "MEMBER";
  const canManageMembers = currentUserRole === "OWNER" || currentUserRole === "ADMIN";
  const assignableRoles = currentUserRole === "OWNER"
    ? ["OWNER", "ADMIN", "MEMBER", "VIEWER"]
    : ["ADMIN", "MEMBER", "VIEWER"];

  const handleAddMember = async (e) => {
    e.preventDefault();
    const trimmedEmail = inviteEmail.trim();
    if (!trimmedEmail || !currentWorkspace?.id || currentWorkspace.id === "ws_default_01") return;

    setInviteLoading(true);
    setMembersError("");
    setMembersSuccess("");
    try {
      const created = await workspaceService.addMember(currentWorkspace.id, {
        email: trimmedEmail,
        role: inviteRole,
      });
      if (created) {
        setMembers((prev) => [...prev, created]);
      } else {
        await fetchMembers(currentWorkspace.id);
      }
      setInviteEmail("");
      setInviteRole("MEMBER");
      if (created?.emailNotification?.sent) {
        setMembersSuccess(`Added ${trimmedEmail} as ${inviteRole} and sent email notification.`);
      } else {
        setMembersSuccess(`Added ${trimmedEmail} as ${inviteRole}.`);
      }
      setTimeout(() => setMembersSuccess(""), 3500);
    } catch (err) {
      setMembersError(err?.message || "Failed to add member to workspace.");
    } finally {
      setInviteLoading(false);
    }
  };

  const handleRoleChange = async (memberId, nextRole) => {
    if (!currentWorkspace?.id) return;
    setUpdatingMemberId(memberId);
    setMembersError("");
    setMembersSuccess("");
    try {
      const updated = await workspaceService.updateMemberRole(currentWorkspace.id, memberId, nextRole);
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, role: updated?.role || nextRole } : m))
      );
      setMembersSuccess(`Updated member role to ${nextRole}.`);
      setTimeout(() => setMembersSuccess(""), 3000);
    } catch (err) {
      setMembersError(err?.message || "Failed to update member role.");
    } finally {
      setUpdatingMemberId(null);
    }
  };

  const handleRemoveMember = async (member) => {
    if (!currentWorkspace?.id || !member?.id) return;
    setUpdatingMemberId(member.id);
    setMembersError("");
    setMembersSuccess("");
    try {
      await workspaceService.removeMember(currentWorkspace.id, member.id);
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      setMembersSuccess(`Removed ${member.user?.email || "member"} from workspace.`);
      setTimeout(() => setMembersSuccess(""), 3000);
    } catch (err) {
      setMembersError(err?.message || "Failed to remove member.");
    } finally {
      setUpdatingMemberId(null);
    }
  };

  const modelOptions = catalog.available_llm_models || FALLBACK_CATALOG.available_llm_models;
  const embeddingInfo =
    catalog.embedding_models?.[0] || FALLBACK_CATALOG.embedding_models[0];

  return (
    <div className="flex flex-col gap-8 w-full max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Settings & Governance
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Manage workspace preferences, multi-agent inference routing, and epistemic verification thresholds.
          </p>
        </div>

        <button
          onClick={handleSave}
          disabled={saveStatus === "saving"}
          className="px-5 py-2.5 bg-[#121316] text-white rounded-xl text-xs font-semibold hover:bg-neutral-800 transition-all shadow-sm self-start sm:self-auto flex items-center gap-2 disabled:opacity-60"
        >
          <span>
            {saveStatus === "saving"
              ? "Saving..."
              : saveStatus === "saved"
              ? "Saved ✓"
              : saveStatus === "error"
              ? "Save Failed"
              : "Save Changes"}
          </span>
        </button>
      </div>

      {saveError && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {saveError}
        </div>
      )}

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
        {/* Navigation Sidebar (3 cols) */}
        <aside className="md:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-3 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-1">
          {[
            { id: "ai-preferences", label: "Model Orchestration", icon: "psychology" },
            { id: "epistemic-defaults", label: "Verification Defaults", icon: "verified" },
            { id: "team-roles", label: "Workspace Members", icon: "group" },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveSection(item.id)}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2.5 transition-all ${
                activeSection === item.id
                  ? "bg-[#006972]/10 text-[#006972] font-semibold"
                  : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
              }`}
            >
              <span className="material-symbols-outlined text-[17px] opacity-80">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </aside>

        {/* Content Viewport (9 cols) */}
        <div className="md:col-span-9 flex flex-col gap-8">
          {/* Section 1: AI Model Routing */}
          {activeSection === "ai-preferences" && (
            <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="font-title-sm text-lg font-semibold text-neutral-900">
                    Model Routing & Orchestration
                  </h2>
                  <p className="text-xs text-neutral-500 mt-1 font-light">
                    Configure active Groq LLM models per ResearchForge agent role (defaults synced with AI Engine).
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border ${
                      catalog.providers?.groq
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-neutral-100 text-neutral-500 border-neutral-200"
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${catalog.providers?.groq ? "bg-emerald-600" : "bg-neutral-400"}`} />
                    Groq {catalog.providers?.groq ? "Active" : "Not Configured"}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">
                    Verification &amp; Gaps
                  </span>
                  <label className="text-xs font-medium text-neutral-800">
                    Verification, Contradiction &amp; Gap Agents
                  </label>
                  <select
                    value={verifierModel}
                    onChange={(e) => setVerifierModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}{m.id === catalog.defaults?.lightweight_model ? " [Default]" : ""}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] font-mono text-neutral-400 truncate">
                    Model ID: {verifierModel}
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">
                    Evidence Extraction
                  </span>
                  <label className="text-xs font-medium text-neutral-800">
                    Claim &amp; Quote Extraction Lead
                  </label>
                  <select
                    value={ingestionModel}
                    onChange={(e) => setIngestionModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}{m.id === catalog.defaults?.extraction_model ? " [Default]" : ""}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] font-mono text-neutral-400 truncate">
                    Model ID: {ingestionModel}
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">
                    Chief Synthesizer
                  </span>
                  <label className="text-xs font-medium text-neutral-800">
                    Planner, Coverage &amp; Dossier Author
                  </label>
                  <select
                    value={synthesizerModel}
                    onChange={(e) => setSynthesizerModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}{m.id === catalog.defaults?.primary_model ? " [Default]" : ""}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] font-mono text-neutral-400 truncate">
                    Model ID: {synthesizerModel}
                  </span>
                </div>
              </div>

              {/* Active Hugging Face Vector Embedding Model */}
              <div className="p-4 rounded-xl bg-[#faf9f5] border border-neutral-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-[11px] font-mono-meta text-neutral-500 uppercase tracking-wider block">
                    Vector RAG &amp; Knowledge Graph Embeddings
                  </span>
                  <span className="text-xs font-semibold text-neutral-900">
                    {embeddingInfo.label}
                  </span>
                  <span className="text-[11px] text-neutral-500 block font-light">
                    Provider: {embeddingInfo.provider} · Strictly calibrated to {embeddingInfo.dimension}-dim pgvector schema
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border shrink-0 ${
                    catalog.providers?.huggingface
                      ? "bg-teal-50 text-teal-800 border-teal-200"
                      : "bg-neutral-100 text-neutral-600 border-neutral-200"
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-600" />
                  HF {catalog.providers?.huggingface ? "Inference + FastEmbed" : "Local FastEmbed"}
                </span>
              </div>

              {/* Failover */}
              <div className="pt-4 border-t border-neutral-100 flex items-center justify-between">
                <div>
                  <span className="text-xs font-medium text-neutral-900 block">Automatic Endpoint Failover</span>
                  <span className="text-xs text-neutral-500 font-light">
                    Pivot between primary (`{catalog.defaults?.primary_model}`) and lightweight (`{catalog.defaults?.lightweight_model}`) Groq models if rate limits or 5xx errors occur.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={failoverEnabled}
                  onChange={(e) => setFailoverEnabled(e.target.checked)}
                  className="accent-[#006972] w-4 h-4 cursor-pointer"
                />
              </div>
            </section>
          )}

          {/* Section 2: Verification Defaults */}
          {activeSection === "epistemic-defaults" && (
            <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
              <div>
                <h2 className="font-title-sm text-lg font-semibold text-neutral-900">
                  Epistemic Verification Thresholds
                </h2>
                <p className="text-xs text-neutral-500 mt-1 font-light">
                  Specify confidence thresholds and rules governing Pass 2 follow-up iteration and contradiction resolution.
                </p>
              </div>

              {/* Threshold Slider */}
              <div className="p-5 rounded-xl bg-neutral-50 flex flex-col gap-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-neutral-900">Minimum Consensus / Follow-Up Threshold</span>
                  <span className="font-mono-meta font-bold text-[#006972]">{consensusThreshold}%</span>
                </div>
                <input
                  type="range"
                  min="75"
                  max="99"
                  value={consensusThreshold}
                  onChange={(e) => setConsensusThreshold(Number(e.target.value))}
                  className="w-full accent-[#006972] cursor-pointer"
                />
                <div className="flex justify-between text-[11px] text-neutral-400 font-mono-meta">
                  <span>75% Exploratory</span>
                  <span>85% Standard Follow-Up</span>
                  <span>95%+ Strict Consensus</span>
                </div>
              </div>

              {/* Contradiction Gate */}
              <div className="flex flex-col gap-3 pt-2">
                <span className="text-xs font-semibold text-neutral-900">Contradiction Handling Gate</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div
                    onClick={() => setContradictionGate("autonomous")}
                    className={`p-4 rounded-xl border cursor-pointer transition-all ${
                      contradictionGate === "autonomous"
                        ? "bg-[#006972]/5 border-[#006972]"
                        : "bg-neutral-50 border-neutral-200 hover:bg-neutral-100"
                    }`}
                  >
                    <span className="text-xs font-semibold text-neutral-900 block">Autonomous Triangulation</span>
                    <span className="text-xs text-neutral-500 mt-1 block leading-relaxed font-light">
                      Cross-checks primary tables and trial cohorts, highlighting variances in footnotes.
                    </span>
                  </div>

                  <div
                    onClick={() => setContradictionGate("human")}
                    className={`p-4 rounded-xl border cursor-pointer transition-all ${
                      contradictionGate === "human"
                        ? "bg-[#006972]/5 border-[#006972]"
                        : "bg-neutral-50 border-neutral-200 hover:bg-neutral-100"
                    }`}
                  >
                    <span className="text-xs font-semibold text-neutral-900 block">Human Gate Approval</span>
                    <span className="text-xs text-neutral-500 mt-1 block leading-relaxed font-light">
                      Halts the execution pipeline and alerts the lead researcher upon divergence &gt;1.5%.
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Section 3: Workspace Members & Role Assignment */}
          {activeSection === "team-roles" && (
            <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="font-title-sm text-lg font-semibold text-neutral-900">
                    Workspace Members &amp; Roles
                  </h2>
                  <p className="text-xs text-neutral-500 mt-1 font-light">
                    Manage access control for <span className="font-medium text-neutral-700">{currentWorkspace?.name || "Active Workspace"}</span>.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono bg-[#006972]/10 text-[#006972] border border-[#006972]/20">
                  Your Role: {currentUserRole}
                </span>
              </div>

              {membersError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                  {membersError}
                </div>
              )}

              {membersSuccess && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">
                  {membersSuccess}
                </div>
              )}

              {/* Invite / Add Member Form */}
              {canManageMembers ? (
                <form
                  onSubmit={handleAddMember}
                  className="p-4 rounded-xl bg-[#faf9f5] border border-neutral-200/80 flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
                >
                  <div className="flex-1 flex flex-col gap-1.5">
                    <label className="text-[11px] font-mono-meta text-neutral-600 uppercase">
                      Registered User Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="researcher@organization.com"
                      className="w-full px-3 py-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-900 focus:outline-none focus:border-[#006972]"
                    />
                  </div>
                  <div className="sm:w-40 flex flex-col gap-1.5">
                    <label className="text-[11px] font-mono-meta text-neutral-600 uppercase">
                      Assign Role
                    </label>
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value)}
                      className="w-full px-3 py-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                    >
                      {assignableRoles.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={inviteLoading || !currentWorkspace?.id || currentWorkspace.id === "ws_default_01"}
                    className="px-4 py-2 bg-[#121316] text-white rounded-lg text-xs font-semibold hover:bg-neutral-800 transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 shrink-0"
                  >
                    <span className="material-symbols-outlined text-[16px]">person_add</span>
                    <span>{inviteLoading ? "Adding..." : "Add Member"}</span>
                  </button>
                </form>
              ) : (
                <div className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 text-xs text-neutral-600">
                  Only workspace <span className="font-semibold">OWNER</span> or <span className="font-semibold">ADMIN</span> members can add users or modify roles.
                </div>
              )}

              {/* Members Table */}
              <div className="border border-neutral-200/80 rounded-xl overflow-hidden">
                {membersLoading ? (
                  <div className="p-6 text-center text-xs text-neutral-500">Loading workspace members...</div>
                ) : members.length === 0 ? (
                  <div className="p-6 text-center text-xs text-neutral-500">
                    No workspace members found.
                  </div>
                ) : (
                  <div className="divide-y divide-neutral-100">
                    {members.map((member) => {
                      const isWorkspaceOwner =
                        member.userId === currentWorkspace?.ownerId ||
                        member.user?.id === currentWorkspace?.ownerId;
                      const isRowLocked =
                        isWorkspaceOwner ||
                        !canManageMembers ||
                        (member.role === "OWNER" && currentUserRole !== "OWNER");
                      const initials = (member.user?.name || member.user?.email || "U")
                        .split(" ")
                        .map((part) => part[0])
                        .join("")
                        .slice(0, 2)
                        .toUpperCase();

                      return (
                        <div
                          key={member.id}
                          className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white hover:bg-neutral-50/60 transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-[#006972]/10 text-[#006972] flex items-center justify-center text-[11px] font-bold shrink-0">
                              {initials}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-neutral-900 truncate">
                                  {member.user?.name || "Workspace User"}
                                </span>
                                {isWorkspaceOwner && (
                                  <span className="px-1.5 py-0.5 rounded bg-teal-50 text-[#006972] border border-teal-200/70 text-[10px] font-mono">
                                    Primary Owner
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-neutral-500 truncate block">
                                {member.user?.email || member.userId}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 self-end sm:self-auto">
                            {isRowLocked ? (
                              <span
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border ${
                                  member.role === "OWNER"
                                    ? "bg-teal-50 text-teal-800 border-teal-200"
                                    : member.role === "ADMIN"
                                    ? "bg-indigo-50 text-indigo-800 border-indigo-200"
                                    : member.role === "VIEWER"
                                    ? "bg-amber-50 text-amber-800 border-amber-200"
                                    : "bg-neutral-100 text-neutral-700 border-neutral-200"
                                }`}
                              >
                                {member.role}
                              </span>
                            ) : (
                              <>
                                <select
                                  value={member.role}
                                  disabled={updatingMemberId === member.id}
                                  onChange={(e) => handleRoleChange(member.id, e.target.value)}
                                  aria-label={`Role for ${member.user?.email || member.userId}`}
                                  className="px-2.5 py-1.5 bg-white rounded-lg border border-neutral-200 text-xs font-medium text-neutral-800 focus:outline-none focus:border-[#006972] disabled:opacity-50"
                                >
                                  {assignableRoles.map((r) => (
                                    <option key={r} value={r}>
                                      {r}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={updatingMemberId === member.id}
                                  onClick={() => handleRemoveMember(member)}
                                  title="Remove member"
                                  className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                                >
                                  <span className="material-symbols-outlined text-[17px]">delete</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Role Capabilities Reference */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                {[
                  { role: "OWNER", desc: "Full control, workspace deletion, and owner assignment." },
                  { role: "ADMIN", desc: "Manage members, clear workspace runs, delete any resource." },
                  { role: "MEMBER", desc: "Create research, upload documents, manage own artifacts." },
                  { role: "VIEWER", desc: "Read-only access to runs, reports, and knowledge graphs." },
                ].map((item) => (
                  <div key={item.role} className="p-3 rounded-xl bg-neutral-50 border border-neutral-200/70">
                    <span className="text-[11px] font-mono font-semibold text-neutral-800 block">
                      {item.role}
                    </span>
                    <span className="text-[11px] text-neutral-500 font-light mt-0.5 block leading-snug">
                      {item.desc}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
