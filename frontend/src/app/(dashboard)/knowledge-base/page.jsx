"use client";

import React, { useState, useEffect } from "react";
import { knowledgeGraphService } from "../../../services/knowledgeGraphService";
import { useWorkspace } from "../../../context/WorkspaceContext";

export default function KnowledgeBasePage() {
  const { currentWorkspace } = useWorkspace();

  const [filterType, setFilterType] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedNode, setSelectedNode] = useState({
    id: "node_pccp_01",
    label: "Predetermined Change Control Plan (PCCP)",
    type: "REGULATORY_ENTITY",
    section: "FDA CDRH Oversight",
    description:
      "A binding protocol cleared under 510(k) or PMA granting device sponsors pre-authorized parameter bounds for machine learning retraining without recurring supplemental clearances.",
    properties: {
      "Statutory Authority": "Section 515C FD&C Act",
      "Epistemic Weight": "0.982 (Verified)",
      "Corroborating Filings": "K231459, K240192",
      "Connected Nodes": "14 Entities",
    },
    edges: [
      { relation: "governs update loop", target: "Adaptive Deep Learning Radiomics", type: "CONCEPT" },
      { relation: "established by", target: "FDA 510(k) Pre-Market Notification", type: "SOURCE" },
      { relation: "bounded claim", target: "MRI Coil Variance 14% ROC Deviation", type: "CLAIM" },
      { relation: "mandates threshold", target: "Non-Inferiority AUC ≥ 0.950", type: "CLAIM" },
    ],
  });

  const [documents] = useState([
    { id: "doc-01", name: "FDA-K231459-Summary.pdf", category: "Regulatory", size: "4.2 MB", claims: 142 },
    { id: "doc-02", name: "JAMA-Oncol-2024-RadAI.pdf", category: "Clinical", size: "2.8 MB", claims: 86 },
    { id: "doc-03", name: "ClinicalTrials-NCT05912.json", category: "Protocol", size: "1.1 MB", claims: 34 },
    { id: "doc-04", name: "EU-AI-Act-Annex-III.pdf", category: "Regulatory", size: "8.4 MB", claims: 98 },
    { id: "doc-05", name: "Siemens-Magnetom-Specs.pdf", category: "Hardware Specs", size: "3.5 MB", claims: 19 },
  ]);

  return (
    <div className="flex flex-col gap-8 w-full">
      {/* Title */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-4xl font-normal text-neutral-900 tracking-tight">
            Knowledge Base
          </h1>
          <p className="text-neutral-500 text-sm mt-1 font-light">
            Verified topological graph connecting empirical claims, primary literature, and domain concepts.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex bg-neutral-100 p-1 rounded-xl border border-neutral-200">
            {["all", "CONCEPTS", "SOURCES", "CLAIMS"].map((tab) => (
              <button
                key={tab}
                onClick={() => setFilterType(tab)}
                className={`px-3 py-1 rounded-lg text-xs font-medium uppercase tracking-wider transition-all ${
                  filterType === tab
                    ? "bg-white text-neutral-900 shadow-sm"
                    : "text-neutral-500 hover:text-neutral-900"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="px-4 py-2 bg-[#121316] text-white rounded-xl text-xs font-medium hover:bg-neutral-800 transition-colors shadow-sm flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[15px]">upload_file</span>
            <span>Upload Document</span>
          </button>
        </div>
      </div>

      {/* Main Graph Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Documents Corpus (3 cols) */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-xs font-semibold text-neutral-900">Document Corpus</span>
            <span className="text-[11px] font-mono-meta text-neutral-400">5 Indexed</span>
          </div>

          <div className="relative">
            <span className="material-symbols-outlined absolute left-3 top-2.5 text-[16px] text-neutral-400">
              search
            </span>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search files..."
              className="w-full pl-9 pr-3 py-2 bg-neutral-50 rounded-xl border border-neutral-200 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972]"
            />
          </div>

          <div className="flex flex-col gap-2 pt-1">
            {documents
              .filter((d) => d.name.toLowerCase().includes(searchQuery.toLowerCase()))
              .map((doc) => (
                <div
                  key={doc.id}
                  className="p-3.5 rounded-xl bg-neutral-50/80 hover:bg-neutral-100/70 border border-neutral-100 transition-colors flex flex-col gap-1 cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-neutral-900 truncate">{doc.name}</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-neutral-400">
                    <span>{doc.category} · {doc.size}</span>
                    <span className="font-mono-meta text-[#006972]">{doc.claims} claims</span>
                  </div>
                </div>
              ))}
          </div>
        </div>

        {/* Center: Graph Canvas (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-4">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-xs font-semibold text-neutral-900">Topological Graph View</span>
            <span className="text-[11px] font-mono-meta text-emerald-600 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Dynamic Projection
            </span>
          </div>

          {/* Interactive SVG Canvas */}
          <div className="relative w-full h-[520px] bg-[#121316] rounded-xl overflow-hidden flex items-center justify-center p-4 shadow-inner">
            <svg className="w-full h-full" viewBox="0 0 600 440" fill="none">
              {/* Subtle Grid */}
              <defs>
                <pattern id="kbGrid" width="30" height="30" patternUnits="userSpaceOnUse">
                  <path d="M 30 0 L 0 0 0 30" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill="url(#kbGrid)" />

              {/* Edge Lines */}
              <line x1="300" y1="220" x2="160" y2="120" stroke="#83f0fd" strokeWidth="1.5" strokeOpacity="0.4" />
              <line x1="300" y1="220" x2="440" y2="130" stroke="#83f0fd" strokeWidth="1.5" strokeOpacity="0.6" />
              <line x1="300" y1="220" x2="180" y2="320" stroke="#83f0fd" strokeWidth="1.5" strokeOpacity="0.5" />
              <line x1="300" y1="220" x2="420" y2="330" stroke="#83f0fd" strokeWidth="1.5" strokeOpacity="0.4" />

              {/* Central Active Node */}
              <g
                transform="translate(300, 220)"
                className="cursor-pointer"
                onClick={() =>
                  setSelectedNode({
                    id: "node_pccp_01",
                    label: "Predetermined Change Control Plan (PCCP)",
                    type: "REGULATORY_ENTITY",
                    section: "FDA CDRH Oversight",
                    description: "Pre-authorized parameter bounds for machine learning retraining without recurring supplemental clearances.",
                    properties: { "Statutory Authority": "Section 515C FD&C Act", "Epistemic Weight": "0.982" },
                    edges: [
                      { relation: "governs", target: "Adaptive Deep Learning Radiomics" },
                      { relation: "established by", target: "FDA 510(k) Pre-Market Notification" },
                    ],
                  })
                }
              >
                <circle cx="0" cy="0" r="38" fill="#1b1c20" stroke="#83f0fd" strokeWidth="2" />
                <circle cx="0" cy="0" r="46" fill="none" stroke="#83f0fd" strokeWidth="1" opacity="0.3" className="animate-ping" />
                <text x="0" y="-4" fill="#ffffff" fontSize="11" fontWeight="bold" textAnchor="middle">
                  PCCP Protocol
                </text>
                <text x="0" y="14" fill="#83f0fd" fontSize="9" textAnchor="middle" fontFamily="monospace">
                  FDA-CDRH
                </text>
              </g>

              {/* Node 1 */}
              <g
                transform="translate(160, 120)"
                className="cursor-pointer"
                onClick={() =>
                  setSelectedNode({
                    id: "node_rad_02",
                    label: "Adaptive Deep Learning Radiomics",
                    type: "CONCEPT",
                    section: "Algorithmic Model",
                    description: "Convolutional neural network for breast tissue segmentation across multi-vendor MRI scanners.",
                    properties: { "AUC Performance": "0.962", "Calibration": "Multi-Vendor" },
                    edges: [{ relation: "regulated by", target: "PCCP Protocol" }],
                  })
                }
              >
                <circle cx="0" cy="0" r="28" fill="#1b1c20" stroke="#c6c6cb" strokeWidth="1.5" />
                <text x="0" y="4" fill="#ffffff" fontSize="9" textAnchor="middle">
                  DL Radiomics
                </text>
              </g>

              {/* Node 2 */}
              <g
                transform="translate(440, 130)"
                className="cursor-pointer"
                onClick={() =>
                  setSelectedNode({
                    id: "node_510k_03",
                    label: "FDA 510(k) Notification K231459",
                    type: "SOURCE",
                    section: "Primary Literature",
                    description: "Predicate pre-market notification cleared for commercial diagnostic deployment.",
                    properties: { "Filing ID": "K231459", "Clearance Date": "Aug 2024" },
                    edges: [{ relation: "established", target: "PCCP Protocol" }],
                  })
                }
              >
                <circle cx="0" cy="0" r="30" fill="#1b1c20" stroke="#83f0fd" strokeWidth="1.5" />
                <text x="0" y="4" fill="#ffffff" fontSize="9" textAnchor="middle">
                  510(k) K231459
                </text>
              </g>

              {/* Node 3 */}
              <g
                transform="translate(180, 320)"
                className="cursor-pointer"
                onClick={() =>
                  setSelectedNode({
                    id: "node_mri_04",
                    label: "MRI Coil Variance 14%",
                    type: "CLAIM",
                    section: "Empirical Divergence",
                    description: "False-positive delta isolated across multi-vendor cohorts unless normalized in k-space.",
                    properties: { "Variance": "14% Delta", "Sample Size": "N=4,200" },
                    edges: [{ relation: "bounded by", target: "PCCP Protocol" }],
                  })
                }
              >
                <circle cx="0" cy="0" r="28" fill="#1b1c20" stroke="#f87171" strokeWidth="1.5" />
                <text x="0" y="4" fill="#ffffff" fontSize="9" textAnchor="middle">
                  Coil Variance
                </text>
              </g>

              {/* Node 4 */}
              <g
                transform="translate(420, 330)"
                className="cursor-pointer"
                onClick={() =>
                  setSelectedNode({
                    id: "node_auc_05",
                    label: "Non-Inferiority AUC ≥ 0.950",
                    type: "CLAIM",
                    section: "Clinical Threshold",
                    description: "Statistical performance threshold required for autonomous diagnostic deployment.",
                    properties: { "Threshold": "AUC 0.950", "Confidence": "99.8%" },
                    edges: [{ relation: "governed by", target: "PCCP Protocol" }],
                  })
                }
              >
                <circle cx="0" cy="0" r="28" fill="#1b1c20" stroke="#83f0fd" strokeWidth="1.5" />
                <text x="0" y="4" fill="#ffffff" fontSize="9" textAnchor="middle">
                  AUC ≥ 0.950
                </text>
              </g>
            </svg>
          </div>
        </div>

        {/* Right Column: Node Details Inspector (3 cols) */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-5">
          <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
            <span className="text-xs font-semibold text-neutral-900">Entity Inspector</span>
            <span className="text-[10px] font-mono-meta uppercase tracking-wider text-[#006972] bg-[#006972]/10 px-2 py-0.5 rounded-full">
              {selectedNode.type}
            </span>
          </div>

          <div>
            <h3 className="font-title-sm text-base font-semibold text-neutral-900 leading-snug">
              {selectedNode.label}
            </h3>
            <span className="text-[11px] font-mono-meta text-neutral-400 block mt-1">
              {selectedNode.section}
            </span>
            <p className="text-xs text-neutral-500 mt-3 leading-relaxed font-light">
              {selectedNode.description}
            </p>
          </div>

          {/* Properties */}
          <div className="pt-4 border-t border-neutral-100 flex flex-col gap-2">
            <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
              Properties
            </span>
            {Object.entries(selectedNode.properties || {}).map(([k, v]) => (
              <div key={k} className="flex justify-between items-center text-xs py-1">
                <span className="text-neutral-500">{k}</span>
                <span className="font-medium text-neutral-900 font-mono-meta text-[11px]">{v}</span>
              </div>
            ))}
          </div>

          {/* Connected Edges */}
          <div className="pt-4 border-t border-neutral-100 flex flex-col gap-2">
            <span className="text-[11px] font-mono-meta text-neutral-400 uppercase tracking-wider">
              Connected Relationships
            </span>
            <div className="flex flex-col gap-2">
              {selectedNode.edges?.map((edge, i) => (
                <div key={i} className="p-2.5 rounded-lg bg-neutral-50 text-xs flex flex-col">
                  <span className="text-[10px] font-mono-meta text-[#006972] uppercase">{edge.relation}</span>
                  <span className="font-medium text-neutral-800 truncate">{edge.target}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
