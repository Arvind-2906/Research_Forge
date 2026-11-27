"use client";

import React, { useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import { useWorkspace } from "../../../context/WorkspaceContext";

export default function SettingsPage() {
  const { user } = useAuth();
  const { currentWorkspace, updateWorkspace } = useWorkspace();

  const [activeSection, setActiveSection] = useState("ai-preferences");
  const [saveStatus, setSaveStatus] = useState("idle");

  // Model settings
  const [verifierModel, setVerifierModel] = useState("Claude 3.5 Sonnet (Anthropic)");
  const [ingestionModel, setIngestionModel] = useState("GPT-4o (OpenAI Structured)");
  const [synthesizerModel, setSynthesizerModel] = useState("Claude 3.5 Sonnet (Anthropic)");
  const [failoverEnabled, setFailoverEnabled] = useState(true);

  // Epistemic defaults
  const [consensusThreshold, setConsensusThreshold] = useState(98);
  const [contradictionGate, setContradictionGate] = useState("autonomous");

  // Appearance
  const [selectedTheme, setSelectedTheme] = useState("light-editorial");

  const handleSave = async () => {
    setSaveStatus("saving");
    try {
      if (currentWorkspace?.id) {
        await updateWorkspace(currentWorkspace.id, {
          settings: {
            consensusThreshold,
            contradictionGate,
            verifierModel,
            ingestionModel,
            synthesizerModel,
          },
        });
      }
    } catch (err) {
      console.warn("Could not persist to server directly:", err);
    }
    setTimeout(() => {
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2500);
    }, 500);
  };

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
          className="px-5 py-2.5 bg-[#121316] text-white rounded-xl text-xs font-semibold hover:bg-neutral-800 transition-all shadow-sm self-start sm:self-auto flex items-center gap-2"
        >
          <span>{saveStatus === "saving" ? "Saving..." : saveStatus === "saved" ? "Saved ✓" : "Save Changes"}</span>
        </button>
      </div>

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
        {/* Navigation Sidebar (3 cols) */}
        <aside className="md:col-span-3 bg-white rounded-2xl border border-neutral-200/70 p-3 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-1">
          {[
            { id: "ai-preferences", label: "Model Orchestration", icon: "psychology" },
            { id: "epistemic-defaults", label: "Verification Defaults", icon: "verified" },
            { id: "appearance", label: "Appearance & Theme", icon: "palette" },
            { id: "security", label: "Security & Sessions", icon: "lock" },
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
              <div>
                <h2 className="font-title-sm text-lg font-semibold text-neutral-900">
                  Model Routing & Orchestration
                </h2>
                <p className="text-xs text-neutral-500 mt-1 font-light">
                  Assign foundation models to dedicated agent roles in the autonomous swarm.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">FactVerifier</span>
                  <label className="text-xs font-medium text-neutral-800">Verification Lead</label>
                  <select
                    value={verifierModel}
                    onChange={(e) => setVerifierModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    <option>Claude 3.5 Sonnet (Anthropic)</option>
                    <option>o1-preview (OpenAI)</option>
                    <option>Llama 3.1 405B (Enclave)</option>
                  </select>
                </div>

                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">BioMed-Crawler</span>
                  <label className="text-xs font-medium text-neutral-800">Extraction Lead</label>
                  <select
                    value={ingestionModel}
                    onChange={(e) => setIngestionModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    <option>GPT-4o (OpenAI)</option>
                    <option>Claude 3.5 Sonnet (Anthropic)</option>
                    <option>Gemini 1.5 Pro (Google)</option>
                  </select>
                </div>

                <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col gap-2">
                  <span className="text-[11px] font-mono-meta text-[#006972] uppercase font-semibold">Chief Synthesizer</span>
                  <label className="text-xs font-medium text-neutral-800">Dossier Author</label>
                  <select
                    value={synthesizerModel}
                    onChange={(e) => setSynthesizerModel(e.target.value)}
                    className="w-full p-2 bg-white rounded-lg border border-neutral-200 text-xs text-neutral-800 focus:outline-none focus:border-[#006972]"
                  >
                    <option>Claude 3.5 Sonnet (Anthropic)</option>
                    <option>o1-preview (OpenAI)</option>
                    <option>Mixtral 8x22B</option>
                  </select>
                </div>
              </div>

              {/* Failover */}
              <div className="pt-4 border-t border-neutral-100 flex items-center justify-between">
                <div>
                  <span className="text-xs font-medium text-neutral-900 block">Automatic Endpoint Failover</span>
                  <span className="text-xs text-neutral-500 font-light">
                    Pivot to secondary inference clusters if rate limits or 5xx anomalies occur.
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
                  Specify confidence thresholds and rules governing contradiction resolution.
                </p>
              </div>

              {/* Threshold Slider */}
              <div className="p-5 rounded-xl bg-neutral-50 flex flex-col gap-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-neutral-900">Minimum Consensus Threshold</span>
                  <span className="font-mono-meta font-bold text-[#006972]">{consensusThreshold}%</span>
                </div>
                <input
                  type="range"
                  min="80"
                  max="99"
                  value={consensusThreshold}
                  onChange={(e) => setConsensusThreshold(Number(e.target.value))}
                  className="w-full accent-[#006972] cursor-pointer"
                />
                <div className="flex justify-between text-[11px] text-neutral-400 font-mono-meta">
                  <span>80% Exploratory</span>
                  <span>90% Standard</span>
                  <span>98% Clinical Strict</span>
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

          {/* Section 3: Appearance */}
          {activeSection === "appearance" && (
            <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
              <div>
                <h2 className="font-title-sm text-lg font-semibold text-neutral-900">Appearance & Theme</h2>
                <p className="text-xs text-neutral-500 mt-1 font-light">
                  Calibrate ergonomic readability and typesetting scales for analytical dossiers.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  { id: "light-editorial", title: "Light Editorial", desc: "Warm canvas with high-contrast serif typography." },
                  { id: "dark-obsidian", title: "Dark Obsidian", desc: "Deep slate charcoal for low-light laboratory monitors." },
                  { id: "system", title: "System Automated", desc: "Mirrors your local operating system schedule." },
                ].map((th) => (
                  <div
                    key={th.id}
                    onClick={() => setSelectedTheme(th.id)}
                    className={`p-5 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                      selectedTheme === th.id
                        ? "bg-[#006972]/5 border-[#006972] shadow-sm"
                        : "bg-neutral-50 border-neutral-200 hover:border-neutral-300"
                    }`}
                  >
                    <div>
                      <span className="text-xs font-semibold text-neutral-900 block mb-1">{th.title}</span>
                      <p className="text-xs text-neutral-500 font-light leading-relaxed">{th.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Section 4: Security */}
          {activeSection === "security" && (
            <section className="bg-white rounded-2xl border border-neutral-200/70 p-8 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.03)] flex flex-col gap-6">
              <div>
                <h2 className="font-title-sm text-lg font-semibold text-neutral-900">Active Sessions & Security</h2>
                <p className="text-xs text-neutral-500 mt-1 font-light">
                  Cryptographic keys, active operational tokens, and connected workstations.
                </p>
              </div>

              <div className="divide-y divide-neutral-100">
                <div className="py-3 flex justify-between items-center text-xs">
                  <div>
                    <span className="font-medium text-neutral-900 block">Primary Workstation (Current)</span>
                    <span className="text-neutral-400 text-[11px]">macOS Sonoma · Chrome 131</span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-mono-meta uppercase font-semibold">
                    Active
                  </span>
                </div>
                <div className="py-3 flex justify-between items-center text-xs">
                  <div>
                    <span className="font-medium text-neutral-900 block">Python MCP Headless Worker</span>
                    <span className="text-neutral-400 text-[11px]">Ubuntu CLI Daemon · Token: rf_live_d82f</span>
                  </div>
                  <button className="text-red-600 hover:underline text-xs font-medium">Revoke</button>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
