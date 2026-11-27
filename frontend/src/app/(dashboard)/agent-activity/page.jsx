"use client";

import React, { useState } from "react";

export default function AgentActivityPage() {
  const [selectedAgentId, setSelectedAgentId] = useState("AGT-904");
  const [viewMode, setViewMode] = useState("traces"); // traces | swarm
  const [searchFilter, setSearchFilter] = useState("");

  const [agents, setAgents] = useState([
    {
      id: "AGT-904",
      name: "FactVerifier-01",
      role: "Epistemic Verifier",
      status: "RUNNING",
      task: "Triangulating Predicate K231459 non-inferiority claims across Mayo & Karolinska cohorts",
      model: "Claude 3.5 Sonnet",
      duration: "04m 12s",
      mandate: "Autonomously verify factual claims extracted against FDA 510(k) registry filings and published peer-reviewed journals.",
      activeInput: "FDA-K231459-Summary.pdf (14 SaMD claims)",
      outputStatus: "12 Verified (99.8%) · 1 divergence flagged",
      toolCalls: [
        { name: 'tavily_search({"query": "FDA 510(k)..."})', latency: "118ms" },
        { name: 'mcp::qdrant_vector_match("/bio-fda-core")', latency: "14ms" },
      ],
    },
    {
      id: "AGT-312",
      name: "BioMed-Crawler",
      role: "Literature Extraction",
      status: "RUNNING",
      task: "Parsing clinical trial endpoint tables in NCT05912948 PDF annex",
      model: "GPT-4o",
      duration: "02m 45s",
      mandate: "Multi-column PDF table extraction, figure OCR, and statistical cohort segmentation.",
      activeInput: "NCT05912948_Protocol_Annex_C.pdf",
      outputStatus: "8 Tables Extracted",
      toolCalls: [
        { name: 'firecrawl_clean_pdf({"pdf_url": "..."})', latency: "410ms" },
      ],
    },
    {
      id: "AGT-108",
      name: "Chief-Synthesizer",
      role: "Dossier Authoring",
      status: "RUNNING",
      task: "Drafting Section 4: Cross-Vendor Sensitivity & Invariant Axiom 01",
      model: "Claude 3.5 Sonnet",
      duration: "08m 10s",
      mandate: "Orchestrates multi-source synthesis, resolves cross-evidence tensions, and drafts publication-grade dossiers.",
      activeInput: "Triangulated Claims Cache #CLM-4400-4481",
      outputStatus: "Section 4 Draft (1,480 words)",
      toolCalls: [
        { name: 'dossier_section_commit({"sec": 4})', latency: "88ms" },
      ],
    },
    {
      id: "AGT-441",
      name: "ArxivDeep-Agent",
      role: "Physics Specialist",
      status: "COMPLETED",
      task: "Extracted 42 claims on LK-99 ambient superconductor replication preprints",
      model: "o1-preview",
      duration: "14m 20s",
      mandate: "Preprint analysis across condensed matter physics and material sciences.",
      activeInput: "arXiv:2307.12008 & 14 replication preprints",
      outputStatus: "42 Claims Structured",
      toolCalls: [
        { name: 'exa_semantic_search({"query": "LK-99 replication"})', latency: "142ms" },
      ],
    },
  ]);

  const activeAgent = agents.find((a) => a.id === selectedAgentId) || agents[0];

  const filteredAgents = agents.filter(
    (ag) =>
      ag.name.toLowerCase().includes(searchFilter.toLowerCase()) ||
      ag.task.toLowerCase().includes(searchFilter.toLowerCase())
  );

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Agent Operations & Telemetry
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Supervisory monitoring, state inspection, and execution traces across distributed research swarms.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex bg-neutral-100 p-1 rounded-xl border border-neutral-200">
            <button
              onClick={() => setViewMode("traces")}
              className={`px-3.5 py-1 rounded-lg text-xs font-medium transition-all ${
                viewMode === "traces"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              Execution Traces
            </button>
            <button
              onClick={() => setViewMode("swarm")}
              className={`px-3.5 py-1 rounded-lg text-xs font-medium transition-all ${
                viewMode === "swarm"
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-500 hover:text-neutral-900"
              }`}
            >
              Swarm Topology
            </button>
          </div>
        </div>
      </div>

      {/* 4 Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Total Agent Executions
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">18,420</span>
            <span className="text-xs font-semibold text-emerald-600">+1,240 24h</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">Cryptographically verified</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Active Swarm Workers
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">3</span>
            <span className="text-xs font-semibold text-emerald-600">Online</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">Omega-04 cluster</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Task Success Ratio
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">99.3%</span>
            <span className="text-xs font-semibold text-[#006972]">Consensus</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">18,294 completed tasks</span>
        </div>

        <div className="bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)]">
          <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
            Average Runtime
          </span>
          <div className="flex items-baseline gap-2 mt-3">
            <span className="font-headline-md text-3xl font-normal text-neutral-900">4.2m</span>
            <span className="text-xs font-semibold text-neutral-600">Per dossier</span>
          </div>
          <span className="text-xs text-neutral-400 mt-2 block">Multi-agent consensus</span>
        </div>
      </div>

      {viewMode === "traces" ? (
        /* Traces Viewport */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Table (7 cols) */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-neutral-200/70 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] overflow-hidden">
            <div className="p-4 border-b border-neutral-100 flex items-center justify-between">
              <input
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Filter agent traces..."
                className="px-3.5 py-1.5 bg-neutral-50 rounded-lg text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972] border border-neutral-200 w-64"
              />
              <span className="text-xs font-mono-meta text-neutral-400">
                {filteredAgents.length} Agents
              </span>
            </div>

            <div className="divide-y divide-neutral-100">
              {filteredAgents.map((ag) => {
                const isSelected = ag.id === activeAgent.id;
                return (
                  <div
                    key={ag.id}
                    onClick={() => setSelectedAgentId(ag.id)}
                    className={`p-6 cursor-pointer transition-all flex flex-col gap-2 ${
                      isSelected ? "bg-neutral-50" : "hover:bg-neutral-50/60"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            ag.status === "RUNNING" ? "bg-emerald-500 animate-pulse" : "bg-neutral-400"
                          }`}
                        />
                        <span className="text-sm font-semibold text-neutral-900">{ag.name}</span>
                        <span className="text-xs text-neutral-400 font-mono-meta">· {ag.role}</span>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-meta font-semibold uppercase ${
                          ag.status === "RUNNING"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-neutral-100 text-neutral-600"
                        }`}
                      >
                        {ag.status}
                      </span>
                    </div>

                    <p className="text-xs text-neutral-700 leading-relaxed font-light pl-4">
                      &ldquo;{ag.task}&rdquo;
                    </p>

                    <div className="flex items-center justify-between pl-4 pt-2 text-[11px] text-neutral-400 font-mono-meta">
                      <span>Model: {ag.model}</span>
                      <span>Duration: {ag.duration}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Inspector (5 cols) */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5 sticky top-24">
            <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
              <div>
                <h3 className="font-title-sm text-base font-semibold text-neutral-900">{activeAgent.name}</h3>
                <span className="text-xs text-neutral-400 font-mono-meta">#{activeAgent.id} · {activeAgent.role}</span>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[10px] font-mono-meta uppercase bg-emerald-50 text-emerald-700 font-semibold">
                {activeAgent.status}
              </span>
            </div>

            <div className="p-4 rounded-xl bg-neutral-50 flex flex-col gap-1">
              <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                Mandate
              </span>
              <p className="text-xs text-neutral-600 leading-relaxed font-light">{activeAgent.mandate}</p>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                Active Execution
              </span>
              <div className="p-3.5 rounded-xl border border-neutral-200 text-xs flex flex-col gap-1">
                <span className="text-neutral-400 text-[11px]">Input Target:</span>
                <span className="font-medium text-neutral-900">{activeAgent.activeInput}</span>
              </div>
              <div className="p-3.5 rounded-xl border border-neutral-200 text-xs flex flex-col gap-1">
                <span className="text-neutral-400 text-[11px]">Output Status:</span>
                <span className="font-medium text-neutral-900">{activeAgent.outputStatus}</span>
              </div>
            </div>

            {/* Tool Calls */}
            <div className="flex flex-col gap-2 pt-2 border-t border-neutral-100">
              <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
                Recent RPC Tool Calls
              </span>
              <div className="flex flex-col gap-2">
                {activeAgent.toolCalls?.map((t, i) => (
                  <div key={i} className="p-2.5 rounded-lg bg-neutral-50 text-xs flex justify-between items-center font-mono-code">
                    <span className="truncate text-neutral-800">{t.name}</span>
                    <span className="text-[#006972] shrink-0 text-[11px] font-medium">{t.latency}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Swarm Graph View */
        <div className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-sm font-semibold text-neutral-900">Consensus Ring Topology</span>
            <span className="text-xs font-mono-meta text-emerald-600">Coordinated Multi-Agent Mesh</span>
          </div>

          <div className="w-full h-[460px] bg-[#121316] rounded-xl overflow-hidden flex items-center justify-center p-4">
            <svg className="w-full h-full" viewBox="0 0 800 400" fill="none">
              <line x1="200" y1="200" x2="400" y2="120" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.5" />
              <line x1="200" y1="200" x2="400" y2="280" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.5" />
              <line x1="400" y1="120" x2="600" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.5" />
              <line x1="400" y1="280" x2="600" y2="200" stroke="#83f0fd" strokeWidth="2" strokeOpacity="0.5" />

              <g transform="translate(200, 200)">
                <circle cx="0" cy="0" r="34" fill="#1b1c20" stroke="#83f0fd" strokeWidth="2" />
                <text x="0" y="4" fill="#ffffff" fontSize="11" fontWeight="bold" textAnchor="middle">Orchestrator</text>
              </g>

              <g transform="translate(400, 120)">
                <circle cx="0" cy="0" r="30" fill="#1b1c20" stroke="#83f0fd" strokeWidth="1.5" />
                <text x="0" y="4" fill="#ffffff" fontSize="10" textAnchor="middle">BioCrawler</text>
              </g>

              <g transform="translate(400, 280)">
                <circle cx="0" cy="0" r="34" fill="#1b1c20" stroke="#83f0fd" strokeWidth="2" />
                <text x="0" y="4" fill="#ffffff" fontSize="10" textAnchor="middle">FactVerifier</text>
              </g>

              <g transform="translate(600, 200)">
                <circle cx="0" cy="0" r="34" fill="#1b1c20" stroke="#83f0fd" strokeWidth="2" />
                <text x="0" y="4" fill="#ffffff" fontSize="10" textAnchor="middle">Synthesizer</text>
              </g>
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}
