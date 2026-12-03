"use client";

import React, { useState, useEffect, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { researchService } from "../../../../services/researchService";
import { projectService } from "../../../../services/projectService";
import { documentService } from "../../../../services/documentService";
import { useWorkspace } from "../../../../context/WorkspaceContext";

function NewResearchContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { currentWorkspace } = useWorkspace();

  const initialTopic = searchParams.get("topic") || "";
  const initialMode = searchParams.get("mode") || "Deep Research";

  // Form State
  const [inquiry, setInquiry] = useState(initialTopic);
  const [depth, setDepth] = useState("deep"); // quick | standard | deep | comprehensive
  const [selectedDomains, setSelectedDomains] = useState(["Academic & Scientific"]);
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState([]);
  const [outputFormat, setOutputFormat] = useState("Executive Briefing");
  const [strictVerification, setStrictVerification] = useState(true);
  const [contradictionFlagging, setContradictionFlagging] = useState(true);
  const [requirePlanApproval, setRequirePlanApproval] = useState(true);
  const [loading, setLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState("");
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [error, setError] = useState("");
  const fileInputRef = useRef(null);

  const templates = [
    { label: "Clinical Efficacy", prompt: "Evaluate cross-cohort clinical non-inferiority trials for diagnostic AI algorithms cleared under FDA 510(k)." },
    { label: "Battery Physics", prompt: "Synthesize empirical limits of lithium dendrite penetration in solid polymer electrolytes at 4C charge rates." },
    { label: "Carbon Border Tax", prompt: "Analyze legal mechanisms and supply-chain exposure under EU CBAM regulation for precision manufacturing." },
  ];

  const domains = [
    "Academic & Scientific",
    "Clinical & Regulatory",
    "Patents & Intellectual Property",
    "Market & Industry",
  ];

  useEffect(() => {
    async function fetchProjects() {
      try {
        const data = await projectService.list(currentWorkspace?.id);
        if (Array.isArray(data) && data.length > 0) {
          setProjects(data);
          setProjectId(data[0].id);
        }
      } catch (err) {
        console.warn("Failed to load projects:", err);
      }
    }
    fetchProjects();
  }, [currentWorkspace?.id]);

  const toggleDomain = (domain) => {
    if (selectedDomains.includes(domain)) {
      if (selectedDomains.length > 1) {
        setSelectedDomains(selectedDomains.filter((d) => d !== domain));
      }
    } else {
      setSelectedDomains([...selectedDomains, domain]);
    }
  };

  const handleFilesSelected = (e) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = "";
    if (selected.length === 0) return;

    const oversized = selected.find((f) => f.size > 6 * 1024 * 1024);
    if (oversized) {
      setError(`"${oversized.name}" exceeds the 6 MB maximum document size.`);
      return;
    }

    setError("");
    setAttachedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const f of selected) {
        const key = `${f.name}:${f.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(f);
        }
      }
      return next;
    });
  };

  const removeAttachedFile = (idx) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleLaunch = async (e) => {
    if (e) e.preventDefault();
    const cleanInquiry = inquiry.trim();
    if (!cleanInquiry) {
      setError("Please enter a research inquiry statement.");
      return;
    }

    setError("");
    setLoading(true);
    setUploadStatus("");

    // Normalize depth
    let backendDepth = depth.toLowerCase();
    if (backendDepth === "quick") backendDepth = "shallow";
    if (backendDepth === "comprehensive") backendDepth = "deep";

    const wsSettings = currentWorkspace?.settings || {};
          const workspaceId =
            currentWorkspace?.id && currentWorkspace.id !== "ws_default_01"
              ? currentWorkspace.id
              : undefined;

          try {
            // ONLY if user attached document(s): upload & index before starting the run
            let documentIds;
            if(attachedFiles.length > 0) {
              documentIds = [];
    for (let i = 0; i < attachedFiles.length; i++) {
      const f = attachedFiles[i];
      setUploadStatus(`Indexing document ${i + 1}/${attachedFiles.length}: ${f.name}...`);
      const uploaded = await documentService.uploadFile({
        workspaceId,
        projectId: projectId || undefined,
        file: f,
      });
      if (uploaded?.id) {
        documentIds.push(uploaded.id);
      }
    }
    setUploadStatus("");
  }

  const payload = {
    question: cleanInquiry,
    title: cleanInquiry.slice(0, 100),
    query: cleanInquiry,
    projectId: projectId || undefined,
    workspaceId,
    ...(documentIds && documentIds.length > 0 ? { documentIds } : {}),
    configuration: {
      researchDepth: backendDepth,
      searchEngines: ["tavily", "exa"],
      autoApprovePlan: !requirePlanApproval,
      maxIterations: 2,
      domains: selectedDomains,
      format: outputFormat,
      strictVerification,
      contradictionFlagging,
      contradictionGate: wsSettings.contradictionGate || "autonomous",
      consensusThreshold: wsSettings.consensusThreshold ?? 85,
      modelRouting: {
        verifierModel: wsSettings.verifierModel || undefined,
        ingestionModel: wsSettings.ingestionModel || undefined,
        synthesizerModel: wsSettings.synthesizerModel || undefined,
        failoverEnabled: wsSettings.failoverEnabled !== undefined ? wsSettings.failoverEnabled : true,
      },
    },
      };

  const res = await researchService.createRun(payload);
  const createdId = res?.id || res?.data?.id;

  if (createdId) {
    // Persist newly created run details locally for immediate offline/client cache
    if (typeof window !== "undefined") {
      try {
        const localRun = {
          id: createdId,
          question: cleanInquiry,
          title: cleanInquiry,
          query: cleanInquiry,
          status: "RUNNING",
          depth: depth === "deep" ? "Deep Synthesis" : depth === "quick" ? "Quick Brief" : "Standard Research",
          domains: selectedDomains,
          sourcesCount: 0,
          claimsCount: 0,
          confidence: null,
          createdAt: new Date().toISOString(),
        };
        const stored = JSON.parse(localStorage.getItem("rf_runs") || "[]");
        localStorage.setItem("rf_runs", JSON.stringify([localRun, ...stored]));
      } catch (storageErr) {
        console.warn("Storage write error:", storageErr);
      }
    }
    router.push(`/research/${createdId}`);
    return;
  }

  throw new Error("No run ID returned from backend");
} catch (err) {
  console.error("Run creation error:", err);
  setError(err?.message || "Failed to create research run on server. Please try again.");
} finally {
  setUploadStatus("");
  setLoading(false);
}
  };

return (
  <div className="flex flex-col gap-10 w-full max-w-5xl mx-auto">
    {/* Header */}
    <div>
      <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
        New Research Formulation
      </h1>
      <p className="text-neutral-500 text-sm mt-1.5 font-light">
        Configure an autonomous synthesis swarm to deconstruct your query, verify primary sources, and author a decision-grade dossier.
      </p>
    </div>

    {error && (
      <div className="p-4 rounded-xl bg-red-50 text-red-700 text-xs border border-red-200">
        {error}
      </div>
    )}

    {/* Main Inquiry Card */}
    <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta">
          Research Inquiry & Hypotheses
        </label>
        <textarea
          value={inquiry}
          onChange={(e) => setInquiry(e.target.value)}
          rows={5}
          className="w-full p-4 bg-neutral-50 hover:bg-neutral-100/60 focus:bg-white text-neutral-900 placeholder:text-neutral-400 rounded-xl border border-neutral-200/80 focus:outline-none focus:border-[#006972] focus:ring-1 focus:ring-[#006972] text-sm leading-relaxed transition-all"
          placeholder="Formulate your research question, core assumptions, and target endpoints..."
        />
      </div>

      {/* Templates */}
      <div className="flex flex-col gap-2">
        <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
          Quick Templates:
        </span>
        <div className="flex flex-wrap gap-2">
          {templates.map((tpl) => (
            <button
              key={tpl.label}
              type="button"
              onClick={() => setInquiry(tpl.prompt)}
              className="px-3.5 py-1.5 rounded-lg bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 text-xs text-neutral-700 transition-colors"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      </div>
    </section>

    {/* Optional Reference Document Upload (RAG + Knowledge Base) */}
    <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta block">
            Reference Documents (Optional RAG)
          </label>
          <p className="text-xs text-neutral-500 mt-1 font-light">
            Attach PDF, DOCX, Markdown, TXT, JSON, or CSV files (up to 6 MB) to include in retrieval and auto-link into this research&apos;s Knowledge Base. Leave empty for standard web-only discovery.
          </p>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.md,.txt,.json,.csv"
          onChange={handleFilesSelected}
          className="hidden"
        />
        <button
          type="button"
          disabled={loading}
          onClick={() => fileInputRef.current?.click()}
          className="px-4 py-2 rounded-xl border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-xs font-medium text-neutral-800 flex items-center gap-1.5 shrink-0 transition-colors disabled:opacity-60"
        >
          <span className="material-symbols-outlined text-[16px] text-[#006972]">upload_file</span>
          <span>Attach Document</span>
        </button>
      </div>

      {attachedFiles.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {attachedFiles.map((file, idx) => (
            <div
              key={`${file.name}-${idx}`}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#006972]/5 border border-[#006972]/25 text-xs text-neutral-800"
            >
              <span className="material-symbols-outlined text-[15px] text-[#006972]">description</span>
              <span className="font-medium max-w-[240px] truncate">{file.name}</span>
              <span className="text-[11px] font-mono-meta text-neutral-400">
                {(file.size / 1024).toFixed(0)} KB
              </span>
              <button
                type="button"
                disabled={loading}
                onClick={() => removeAttachedFile(idx)}
                className="text-neutral-400 hover:text-red-600 transition-colors"
                aria-label={`Remove ${file.name}`}
              >
                <span className="material-symbols-outlined text-[15px]">close</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </section>

    {/* Research Depth Matrix */}
    <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5">
      <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta">
        Autonomous Exploration Depth
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { id: "quick", title: "Quick Brief", est: "1-2 min", desc: "Rapid executive snapshot from top 5 primary sources." },
          { id: "standard", title: "Standard", est: "3-5 min", desc: "Cross-verified synthesis over 15-25 references." },
          { id: "deep", title: "Deep Research", est: "8-12 min", desc: "Recursive multi-agent swarm with contradiction gates." },
          { id: "comprehensive", title: "Comprehensive", est: "20+ min", desc: "Exhaustive literature mapping across thousands of nodes." },
        ].map((d) => {
          const active = depth === d.id;
          return (
            <div
              key={d.id}
              onClick={() => setDepth(d.id)}
              className={`p-5 rounded-xl cursor-pointer transition-all border flex flex-col justify-between ${active
                  ? "bg-[#006972]/5 border-[#006972] shadow-sm"
                  : "bg-white border-neutral-200/80 hover:border-neutral-300"
                }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-semibold text-neutral-900">{d.title}</span>
                  {active && <span className="w-2 h-2 rounded-full bg-[#006972]" />}
                </div>
                <span className="text-[11px] font-mono-meta text-neutral-400 block">{d.est}</span>
                <p className="text-xs text-neutral-500 mt-2.5 leading-relaxed">{d.desc}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>

    {/* Scopes & Project Binding */}
    <section className="grid grid-cols-1 md:grid-cols-2 gap-8">
      {/* Domain Scopes */}
      <div className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
        <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta">
          Target Literature Domains
        </label>
        <div className="flex flex-col gap-2">
          {domains.map((dom) => {
            const active = selectedDomains.includes(dom);
            return (
              <button
                key={dom}
                type="button"
                onClick={() => toggleDomain(dom)}
                className={`p-3 rounded-xl border text-xs text-left font-medium transition-all flex items-center justify-between ${active
                    ? "bg-[#006972]/5 border-[#006972] text-[#006972]"
                    : "bg-neutral-50 border-neutral-200 text-neutral-700 hover:bg-neutral-100"
                  }`}
              >
                <span>{dom}</span>
                {active && <span className="material-symbols-outlined text-[16px]">check</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Project & Format Binding */}
      <div className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5 justify-between">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta">
              Assign to Project
            </label>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="w-full px-4 py-2.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
            >
              <option value="">Independent Synthesis (Unassigned)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-neutral-900 uppercase tracking-wider font-mono-meta">
              Dossier Output Format
            </label>
            <select
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value)}
              className="w-full px-4 py-2.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
            >
              <option value="Executive Briefing">Executive Briefing (Academic Summary)</option>
              <option value="Comprehensive Dossier">Comprehensive Scientific Dossier (with Data Tables)</option>
              <option value="Literature Review">Systematic Literature Review (PRISMA Format)</option>
            </select>
          </div>
        </div>

        {/* Verification Guardrails */}
        <div className="pt-4 border-t border-neutral-100 flex items-center justify-between">
          <span className="text-xs text-neutral-600">Strict Epistemic Verification</span>
          <input
            type="checkbox"
            checked={strictVerification}
            onChange={(e) => setStrictVerification(e.target.checked)}
            className="accent-[#006972] w-4 h-4 cursor-pointer"
          />
        </div>
      </div>
    </section>

    {/* Launch Action */}
    <div className="flex items-center justify-end gap-4 pb-12">
      <button
        type="button"
        onClick={() => router.push("/dashboard")}
        className="px-6 py-3 rounded-xl border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50 transition-colors"
      >
        Discard
      </button>
      <button
        type="button"
        onClick={handleLaunch}
        disabled={loading}
        className="px-8 py-3 rounded-xl bg-[#121316] hover:bg-neutral-800 text-white text-xs font-semibold transition-all shadow-md flex items-center gap-2"
      >
        {loading ? (
            <span>{uploadStatus || "Deploying Swarm Fleet..."}</span>
        ) : (
          <>
            <span>Initialize Autonomous Synthesis</span>
            <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
          </>
        )}
      </button>
    </div>
  </div>
);
}

export default function NewResearchPage() {
  return (
    <Suspense fallback={<div className="p-8 text-neutral-400 font-mono-meta">Loading formulation...</div>}>
      <NewResearchContent />
    </Suspense>
  );
}
