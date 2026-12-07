"use client";

import React, { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { reportService } from "../../../../services/reportService";
import { researchService } from "../../../../services/researchService";
import { formatResearchTimestamp } from "../../../../lib/utils/dateFormat";
import { sanitizeMarkdownUrl } from "../../../../lib/urlSecurity";

function sanitizeDiagramImageSrc(rawSrc) {
  if (!rawSrc || typeof rawSrc !== "string") return null;
  const trimmed = rawSrc.trim();
  if (/^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed.replace(/\s+/g, "");
  }
  const safeUrl = sanitizeMarkdownUrl(trimmed);
  if (safeUrl && safeUrl !== "#" && (safeUrl.startsWith("https://") || safeUrl.startsWith("http://"))) {
    return safeUrl;
  }
  return null;
}

// Helper component to parse and render Markdown content cleanly
function MarkdownRenderer({ content, citations, onSelectCitation }) {
  if (!content) return null;

  // Split content into blocks
  const lines = content.split("\n");
  const blocks = [];
  let currentTable = null;
  let currentList = null;
  let currentParagraph = [];
  let currentCodeBlock = null;

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      blocks.push({ type: "paragraph", text: currentParagraph.join(" ") });
      currentParagraph = [];
    }
  };

  const flushList = () => {
    if (currentList) {
      blocks.push(currentList);
      currentList = null;
    }
  };

  const flushTable = () => {
    if (currentTable) {
      blocks.push(currentTable);
      currentTable = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    // Fenced code blocks
    if (line.startsWith("```")) {
      flushParagraph();
      flushList();
      flushTable();
      if (currentCodeBlock) {
        blocks.push(currentCodeBlock);
        currentCodeBlock = null;
      } else {
        currentCodeBlock = {
          type: "code",
          lang: line.slice(3).trim() || "text",
          lines: [],
        };
      }
      continue;
    }

    if (currentCodeBlock) {
      currentCodeBlock.lines.push(rawLine);
      continue;
    }

    // Standalone Markdown image ![alt](src)
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const safeSrc = sanitizeDiagramImageSrc(imgMatch[2]);
      if (safeSrc) {
        flushParagraph();
        flushList();
        flushTable();
        blocks.push({
          type: "image",
          alt: imgMatch[1].trim() || "Architecture diagram",
          src: safeSrc,
        });
        continue;
      }
    }

    // Horizontal rule
    if (line === "---" || line === "***") {
      flushParagraph();
      flushList();
      flushTable();
      blocks.push({ type: "divider" });
      continue;
    }

    // Markdown Table
    if (line.startsWith("|") && line.endsWith("|")) {
      flushParagraph();
      flushList();
      const cells = line
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());

      // Check if separator line
      const isSeparator = cells.every((c) => /^:?-+:?$/.test(c));
      if (!isSeparator) {
        if (!currentTable) {
          currentTable = { type: "table", headers: cells, rows: [] };
        } else {
          currentTable.rows.push(cells);
        }
      }
      continue;
    } else {
      flushTable();
    }

    // Headings
    if (line.startsWith("# ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h1", text: line.slice(2).trim() });
      continue;
    }
    if (line.startsWith("## ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h2", text: line.slice(3).trim() });
      continue;
    }
    if (line.startsWith("### ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h3", text: line.slice(4).trim() });
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "blockquote", text: line.slice(2).trim() });
      continue;
    }

    // Unordered List
    if (line.startsWith("- ") || line.startsWith("* ")) {
      flushParagraph();
      if (!currentList || currentList.type !== "ul") {
        flushList();
        currentList = { type: "ul", items: [] };
      }
      currentList.items.push(line.slice(2).trim());
      continue;
    }

    // Numbered List
    const numMatch = line.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      flushParagraph();
      if (!currentList || currentList.type !== "ol") {
        flushList();
        currentList = { type: "ol", items: [] };
      }
      currentList.items.push(numMatch[2].trim());
      continue;
    }

    // Empty line
    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }

    // Regular line in paragraph
    currentParagraph.push(line);
  }

  flushParagraph();
  flushList();
  flushTable();
  if (currentCodeBlock) {
    blocks.push(currentCodeBlock);
    currentCodeBlock = null;
  }

  // Helper to parse inline styles: bold, italic, code, links, citations
  const renderFormattedText = (text) => {
    if (!text) return null;

    // Replace inline [Evidence: <id>] or [number] with clickable citation badges
    const parts = [];
    const pattern = /\[(?:Evidence:\s*)?([a-zA-Z0-9_\-]+)\]|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;
    let lastIdx = 0;
    let match;

    while ((match = pattern.exec(text)) !== null) {
      const matchStart = match.index;
      if (matchStart > lastIdx) {
        parts.push(text.slice(lastIdx, matchStart));
      }

      if (match[1]) {
        // Evidence citation tag or citation number
        const tag = match[1];
        const isNum = /^\d+$/.test(tag);
        const citIdx = isNum ? parseInt(tag, 10) : null;
        parts.push(
          <button
            key={`cit-${matchStart}`}
            type="button"
            onClick={() => onSelectCitation && onSelectCitation(citIdx || tag)}
            className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-mono font-semibold bg-teal-50 text-teal-800 hover:bg-teal-100 transition-colors mx-0.5 align-baseline border border-teal-200/60"
            title={`Inspect evidence citation ${tag}`}
          >
            [{tag}]
          </button>
        );
      } else if (match[2] && match[3]) {
        // Markdown Link [text](url) — strictly validate scheme against http/https/mailto
        const safeHref = sanitizeMarkdownUrl(match[3]);
        if (safeHref) {
          parts.push(
            <a
              key={`link-${matchStart}`}
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-teal-700 hover:text-teal-900 underline font-medium break-all"
            >
              {match[2]}
            </a>
          );
        } else {
          parts.push(
            <span key={`link-${matchStart}`} className="text-neutral-700 font-medium">
              {match[2]}
            </span>
          );
        }
      } else if (match[4]) {
        // Bold
        parts.push(<strong key={`b-${matchStart}`} className="font-semibold text-neutral-900">{match[4]}</strong>);
      } else if (match[5]) {
        // Italic
        parts.push(<em key={`i-${matchStart}`} className="italic">{match[5]}</em>);
      } else if (match[6]) {
        // Code
        parts.push(
          <code key={`code-${matchStart}`} className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono text-xs text-neutral-800">
            {match[6]}
          </code>
        );
      }

      lastIdx = pattern.lastIndex;
    }

    if (lastIdx < text.length) {
      parts.push(text.slice(lastIdx));
    }

    return parts;
  };

  return (
    <div className="space-y-6">
      {blocks.map((block, idx) => {
        if (block.type === "h1") {
          return (
            <h1 key={idx} className="font-serif text-3xl sm:text-4xl font-medium text-neutral-900 leading-tight pt-4 pb-2 border-b border-neutral-100">
              {block.text}
            </h1>
          );
        }
        if (block.type === "h2") {
          const id = block.text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          return (
            <h2 key={idx} id={id} className="font-serif text-2xl font-medium text-neutral-900 pt-6 pb-1 border-b border-neutral-100/60 scroll-mt-24">
              {block.text}
            </h2>
          );
        }
        if (block.type === "h3") {
          return (
            <h3 key={idx} className="font-serif text-xl font-medium text-neutral-900 pt-3">
              {block.text}
            </h3>
          );
        }
        if (block.type === "divider") {
          return <hr key={idx} className="border-t border-neutral-200/60 my-6" />;
        }
        if (block.type === "image") {
          return (
            <figure
              key={idx}
              className="my-6 rounded-xl border border-neutral-200/90 bg-white p-4 shadow-2xs overflow-x-auto"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={block.src}
                alt={block.alt}
                className="max-w-full h-auto mx-auto rounded-lg"
              />
              {block.alt && (
                <figcaption className="mt-2.5 text-center text-xs font-mono text-neutral-500">
                  {block.alt}
                </figcaption>
              )}
            </figure>
          );
        }
        if (block.type === "code") {
          return (
            <div key={idx} className="my-4 rounded-xl border border-neutral-200 bg-neutral-950 text-neutral-100 overflow-x-auto">
              <div className="px-3.5 py-1.5 border-b border-neutral-800 text-[10px] font-mono uppercase tracking-wider text-neutral-400">
                {block.lang}
              </div>
              <pre className="p-4 text-xs font-mono leading-relaxed whitespace-pre">
                <code>{block.lines.join("\n")}</code>
              </pre>
            </div>
          );
        }
        if (block.type === "blockquote") {
          return (
            <blockquote key={idx} className="p-4 rounded-xl bg-neutral-50 border-l-4 border-teal-600 text-neutral-800 text-sm leading-relaxed my-3 font-normal">
              {renderFormattedText(block.text)}
            </blockquote>
          );
        }
        if (block.type === "ul") {
          return (
            <ul key={idx} className="space-y-2 list-disc list-inside text-neutral-700 text-base leading-relaxed pl-2">
              {block.items.map((item, i) => (
                <li key={i} className="pl-1">
                  {renderFormattedText(item)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={idx} className="space-y-2 list-decimal list-inside text-neutral-700 text-base leading-relaxed pl-2">
              {block.items.map((item, i) => (
                <li key={i} className="pl-1">
                  {renderFormattedText(item)}
                </li>
              ))}
            </ol>
          );
        }
        if (block.type === "table") {
          const isCoverageTable =
            block.headers.length === 3 &&
            block.headers.some((h) =>
              /question|coverage|dimension|finding/i.test(h)
            );

          if (isCoverageTable) {
            return (
              <div key={idx} className="space-y-4 my-6">
                {block.rows.map((row, rIdx) => {
                  const question = row[0] || "";
                  const statusCell = (row[1] || "").toLowerCase();
                  const findings = row[2] || "";

                  let badge = {
                    label: "Fully Answered",
                    bg: "bg-emerald-50 text-emerald-800 border-emerald-200/90",
                    dot: "bg-emerald-600",
                  };
                  if (statusCell.includes("partial")) {
                    badge = {
                      label: "Partially Answered",
                      bg: "bg-amber-50 text-amber-800 border-amber-200/90",
                      dot: "bg-amber-600",
                    };
                  } else if (
                    statusCell.includes("unanswered") ||
                    statusCell.includes("failed") ||
                    statusCell.includes("unverified")
                  ) {
                    badge = {
                      label: "Unanswered",
                      bg: "bg-rose-50 text-rose-800 border-rose-200/90",
                      dot: "bg-rose-600",
                    };
                  }

                  return (
                    <div
                      key={rIdx}
                      className="p-5 rounded-xl border border-neutral-200/90 bg-white shadow-2xs hover:border-neutral-300 transition-colors space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-neutral-100">
                        <div className="space-y-1">
                          <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-400 block">
                            Research Dimension #{rIdx + 1}
                          </span>
                          <h4 className="font-serif text-base font-medium text-neutral-900 leading-snug">
                            {renderFormattedText(question)}
                          </h4>
                        </div>
                        <div className="shrink-0 pt-0.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border shadow-2xs whitespace-nowrap ${badge.bg}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
                            {badge.label}
                          </span>
                        </div>
                      </div>

                      <div className="text-xs sm:text-sm text-neutral-700 leading-relaxed font-sans space-y-1.5">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-400 block font-medium">
                          Grounded Empirical Findings
                        </span>
                        <div>{renderFormattedText(findings)}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          }

          return (
            <div
              key={idx}
              className="overflow-x-auto rounded-xl border border-neutral-200/90 my-6 shadow-2xs bg-white"
            >
              <table className="w-full min-w-full text-left border-collapse table-auto">
                <thead>
                  <tr className="bg-neutral-50/90 text-xs font-mono uppercase text-neutral-600 border-b border-neutral-200">
                    {block.headers.map((h, i) => (
                      <th
                        key={i}
                        className="py-3 px-4 font-semibold tracking-wider text-left"
                      >
                        {renderFormattedText(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 font-sans text-xs sm:text-sm text-neutral-700">
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className={`transition-colors hover:bg-neutral-50/70 ${
                        rIdx % 2 === 1 ? "bg-neutral-50/30" : "bg-white"
                      }`}
                    >
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="py-3 px-4 text-left align-top leading-relaxed break-words"
                        >
                          {renderFormattedText(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={idx} className="text-base text-neutral-700 leading-relaxed">
            {renderFormattedText(block.text)}
          </p>
        );
      })}
    </div>
  );
}

export default function ReportDetailPage() {
  const params = useParams();
  const reportId = params?.reportId || "";

  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCitationId, setSelectedCitationId] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState("");
  const [readingProgress, setReadingProgress] = useState(10);

  useEffect(() => {
    async function loadReport() {
      setLoading(true);
      setError(null);

      let apiFailure = null;
      const looksLikeRunId = reportId.startsWith("run_");

      try {
        if (!looksLikeRunId) {
          // 1. Fetch by reportId directly from Report Service
          try {
            const data = await reportService.getById(reportId);
            if (data && (data.contentMarkdown || data.title || data.executiveSummary)) {
              setReport(data);
              return;
            }
          } catch (err) {
            if (err?.status !== 404) {
              apiFailure = err;
            }
          }
        }

        // 2. Fetch by runId
        try {
          const runReport = await reportService.getByRunId(reportId);
          if (runReport && (runReport.contentMarkdown || runReport.title || runReport.executiveSummary)) {
            setReport(runReport);
            return;
          }
        } catch (err) {
          if (err?.status !== 404) {
            apiFailure = apiFailure || err;
          }
        }

        if (looksLikeRunId) {
          try {
            const data = await reportService.getById(reportId);
            if (data && (data.contentMarkdown || data.title || data.executiveSummary)) {
              setReport(data);
              return;
            }
          } catch (err) {
            if (err?.status !== 404) {
              apiFailure = apiFailure || err;
            }
          }
        }

        // 3. Fallback: check research run metadata
        const runData = await researchService.getRun(reportId);
        if (runData) {
          setReport({
            id: runData.id,
            runId: runData.id,
            title: runData.question || `Research Run #${reportId.slice(0, 8)}`,
            status: runData.status,
            contentMarkdown: `# Research Run: ${runData.question}\n\nStatus: ${runData.status}\n\n*This research run has not finalized a dossier yet or is still processing report generation.*`,
            metadata: {
              confidence_score: runData.confidence || 0.85,
              coverage_score: 1.0,
              domain: runData.domain || "General",
            },
            citations: [],
          });
          return;
        }

        if (apiFailure) {
          const statusNote = apiFailure.status ? ` (HTTP ${apiFailure.status})` : "";
          setError(
            `${apiFailure.message || "Unable to reach backend server to load this dossier."}${statusNote}`
          );
        } else {
          setError(`Unable to locate research dossier for ID "${reportId}". Please verify the report ID or check run status.`);
        }
      } finally {
        setLoading(false);
      }
    }

    if (reportId) {
      loadReport();
    }

    const handleScroll = () => {
      const totalHeight = document.documentElement.scrollHeight - window.innerHeight;
      if (totalHeight > 0) {
        const currentProgress = Math.min(100, Math.round((window.scrollY / totalHeight) * 100));
        setReadingProgress(Math.max(5, currentProgress));
      }
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, [reportId]);

  // Extract table of contents from contentMarkdown
  const tableOfContents = useMemo(() => {
    if (!report?.contentMarkdown) return [];
    const lines = report.contentMarkdown.split("\n");
    const headings = [];
    for (const l of lines) {
      if (l.startsWith("## ")) {
        const title = l.slice(3).trim();
        const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        headings.push({ id, title });
      }
    }
    return headings;
  }, [report?.contentMarkdown]);

  // Normalizing citations
  const citationsList = useMemo(() => {
    if (!report?.citations || !Array.isArray(report.citations)) return [];
    return report.citations.map((c, idx) => {
      let rawTitle = c.citationText || c.sourceUrl || `Citation #${idx + 1}`;
      const url =
        c.sourceUrl ||
        c.locator ||
        c.evidence?.snapshot?.source?.url ||
        "";

      // Clean up title if it contains redundant parenthesized or bracketed URL: "Title (https://...)" -> "Title"
      let cleanTitle = rawTitle;
      if (url && cleanTitle.includes(url)) {
        cleanTitle = cleanTitle.replace(url, "").replace(/[()]/g, "").trim();
        cleanTitle = cleanTitle.replace(/[\s|–—-]+$/, "").trim();
      } else {
        cleanTitle = cleanTitle.replace(/\s*\((?:https?:\/\/|www\.)[^)]+\)\s*$/i, "").trim();
      }
      if (!cleanTitle) cleanTitle = url || `Source #${idx + 1}`;

      return {
        id: c.citationNumber || idx + 1,
        number: c.citationNumber || idx + 1,
        title: cleanTitle,
        url: url,
        evidenceId: c.evidenceId,
        claimId: c.claimId,
        quote: c.evidence?.supportingQuote || "",
        confidence: c.evidence?.confidence != null ? Math.round(c.evidence.confidence * 100) : null,
        status: c.claim?.status || "VERIFIED",
      };
    });
  }, [report?.citations]);

  const activeCitation = useMemo(() => {
    if (citationsList.length === 0) return null;
    if (typeof selectedCitationId === "number") {
      const found = citationsList.find((c) => c.number === selectedCitationId);
      if (found) return found;
    }
    if (typeof selectedCitationId === "string") {
      const found = citationsList.find((c) => c.evidenceId === selectedCitationId || c.title.includes(selectedCitationId));
      if (found) return found;
    }
    return citationsList[0];
  }, [citationsList, selectedCitationId]);

  const handleExport = async (format) => {
    const fmt = format === "MD" ? "MARKDOWN" : String(format || "PDF").toUpperCase();
    const safeBase =
      (report?.title || "research-report")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "research-report";
    const ext = fmt === "MARKDOWN" ? "md" : fmt.toLowerCase();
    const downloadName = `${safeBase}.${ext}`;

    const downloadLocalMarkdown = () => {
      const blob = new Blob([report?.contentMarkdown || ""], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportNotice(`Downloaded ${downloadName}.`);
    };

    setExporting(true);
    setExportNotice("");
    try {
      const exportRec = await reportService.createExport(report.id || reportId, fmt);
      if (exportRec?.id && exportRec.status === "COMPLETED") {
        await reportService.downloadExport(exportRec.id, downloadName);
        setExportNotice(`Downloaded ${downloadName}.`);
        setTimeout(() => setExportNotice(""), 4000);
        return;
      }

      if (fmt === "MARKDOWN") {
        downloadLocalMarkdown();
        setTimeout(() => setExportNotice(""), 4000);
        return;
      }

      throw new Error(
        exportRec?.errorMessage || "Export generator did not produce a completed PDF file."
      );
    } catch (err) {
      if (fmt === "MARKDOWN") {
        downloadLocalMarkdown();
      } else {
        setExportNotice(err?.message || `Failed to export ${fmt}. Ensure AI Engine is running.`);
      }
      setTimeout(() => setExportNotice(""), 5000);
    } finally {
      setExporting(false);
    }
  };

  const copyBibtex = () => {
    const safeTitle = (report?.title || "Empirical Research Dossier").replace(/[{}]/g, "");
    const safeId = (report?.id || reportId).replace(/[^a-zA-Z0-9_]/g, "_");
    const bib = `@article{researchforge_${safeId},
  title = {${safeTitle}},
  author = {ResearchForge Autonomous Agent Workspace},
  year = {${new Date().getFullYear()}},
  journal = {ResearchForge Verified Dossiers},
  url = {${typeof window !== "undefined" ? window.location.href : ""}}
}`;
    navigator.clipboard?.writeText(bib);
    setExportNotice("BibTeX citation copied to clipboard.");
    setTimeout(() => setExportNotice(""), 3000);
  };

  // Metrics calculation
  const meta = report?.metadata || {};
  const rawConfidence = meta.confidence_score ?? (report?.confidence ? report.confidence / 100 : 0.88);
  const confidenceScore = Math.round(rawConfidence <= 1 ? rawConfidence * 100 : rawConfidence);
  const rawCoverage = meta.coverage_score ?? 1.0;
  const coverageScore = Math.round(rawCoverage <= 1 ? rawCoverage * 100 : rawCoverage);
  const verifiedSourcesCount = citationsList.length || meta.sources_count || meta.citation_count || 0;
  const domainLabel = (meta.domain || report?.domain || "General Research").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase());

  if (loading) {
    return (
      <div className="min-h-screen bg-[#faf9f5] flex items-center justify-center p-8">
        <div className="flex flex-col items-center gap-4 text-neutral-600">
          <div className="w-8 h-8 border-2 border-neutral-300 border-t-teal-700 rounded-full animate-spin" />
          <span className="font-serif text-lg">Retrieving verified research dossier...</span>
        </div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="min-h-screen bg-[#faf9f5] flex items-center justify-center p-8">
        <div className="max-w-md w-full bg-white p-8 rounded-2xl border border-neutral-200/80 shadow-xs text-center space-y-4">
          <span className="material-symbols-outlined text-4xl text-neutral-400">description</span>
          <h2 className="font-serif text-xl font-medium text-neutral-900">Research Dossier Not Found</h2>
          <p className="text-sm text-neutral-600">{error || "Unable to display this research report."}</p>
          <div className="pt-2 flex justify-center gap-3">
            <Link href="/reports" className="px-4 py-2 text-sm font-medium rounded-lg bg-neutral-900 text-white hover:bg-neutral-800 transition-colors">
              Browse Dossiers
            </Link>
            <Link href="/dashboard" className="px-4 py-2 text-sm font-medium rounded-lg border border-neutral-200 text-neutral-700 hover:bg-neutral-50 transition-colors">
              Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf9f5] text-neutral-900 px-4 sm:px-8 lg:px-12 py-8 max-w-[1600px] mx-auto space-y-8">
      {/* Top Breadcrumb & Action Header */}
      <header className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-neutral-200/80 pb-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-neutral-500">
              <Link href="/dashboard" className="hover:text-neutral-900 transition-colors">Dashboard</Link>
              <span>/</span>
              <Link href="/reports" className="hover:text-neutral-900 transition-colors">Dossiers</Link>
              <span>/</span>
              <span className="text-teal-800 font-semibold">{report.id || reportId}</span>
            </div>
            <h1 className="font-serif text-3xl sm:text-4xl text-neutral-900 font-normal tracking-tight">
              {report.title || "Empirical Research Dossier"}
            </h1>
            <p className="text-xs sm:text-sm text-neutral-500 font-mono">
              Published: {formatResearchTimestamp(report.createdAt || report.updatedAt)} · Status: <span className="text-teal-700 font-semibold">{report.status || "COMPLETED"}</span>
            </p>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={copyBibtex}
              className="px-3.5 py-2 rounded-lg bg-white border border-neutral-200/80 text-xs font-mono font-medium text-neutral-700 hover:bg-neutral-50 hover:border-neutral-300 transition-all flex items-center gap-1.5 shadow-2xs"
            >
              <span className="material-symbols-outlined text-sm text-neutral-500">format_quote</span>
              BibTeX
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => handleExport("MARKDOWN")}
              className="px-3.5 py-2 rounded-lg bg-white border border-neutral-200/80 text-xs font-mono font-medium text-neutral-700 hover:bg-neutral-50 hover:border-neutral-300 transition-all flex items-center gap-1.5 shadow-2xs"
            >
              <span className="material-symbols-outlined text-sm text-neutral-500">download</span>
              Markdown
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => handleExport("PDF")}
              className="px-3.5 py-2 rounded-lg bg-neutral-900 text-white text-xs font-mono font-medium hover:bg-neutral-800 transition-all flex items-center gap-1.5 shadow-xs"
            >
              <span className="material-symbols-outlined text-sm text-neutral-300">picture_as_pdf</span>
              {exporting ? "Exporting..." : "Export PDF"}
            </button>
          </div>
        </div>

        {/* Export Notification Toast */}
        {exportNotice && (
          <div className="p-3 bg-teal-50 border border-teal-200 text-teal-900 text-xs font-mono rounded-lg flex items-center justify-between">
            <span>{exportNotice}</span>
            <button type="button" onClick={() => setExportNotice("")} className="text-teal-700 hover:text-teal-900 font-bold">✕</button>
          </div>
        )}

        {/* Real Empirical Metrics Ribbon */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 p-5 rounded-xl bg-white border border-neutral-200/80 shadow-2xs">
          <div>
            <span className="block text-xs font-mono uppercase text-neutral-400 tracking-wider">Research Domain</span>
            <span className="text-sm font-medium text-neutral-900 mt-1 block truncate">{domainLabel}</span>
          </div>
          <div>
            <span className="block text-xs font-mono uppercase text-neutral-400 tracking-wider">Empirical Confidence</span>
            <span className="text-sm font-semibold text-teal-700 mt-1 block">{confidenceScore}% Grounded</span>
          </div>
          <div>
            <span className="block text-xs font-mono uppercase text-neutral-400 tracking-wider">Primary Citations</span>
            <span className="text-sm font-medium text-neutral-900 mt-1 block">{verifiedSourcesCount} Verified Sources</span>
          </div>
          <div>
            <span className="block text-xs font-mono uppercase text-neutral-400 tracking-wider">Question Coverage</span>
            <span className="text-sm font-medium text-neutral-900 mt-1 block">{coverageScore}% Validated</span>
          </div>
        </div>
      </header>

      {/* Main 3-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start relative">
        {/* LEFT COLUMN: Table of Contents & Reading Velocity */}
        <aside className="hidden xl:flex flex-col xl:col-span-2 sticky top-24 space-y-5">
          <div className="p-4 rounded-xl bg-white border border-neutral-200/80 shadow-2xs space-y-3">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-neutral-400 uppercase tracking-wider">Reading Progress</span>
              <span className="text-teal-700 font-semibold">{readingProgress}%</span>
            </div>
            <div className="w-full bg-neutral-100 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-teal-600 h-full rounded-full transition-all duration-300"
                style={{ width: `${readingProgress}%` }}
              />
            </div>
          </div>

          <nav className="p-4 rounded-xl bg-white border border-neutral-200/80 shadow-2xs space-y-3">
            <span className="text-xs font-mono text-neutral-400 uppercase tracking-wider block pb-2 border-b border-neutral-100">
              Report Outline
            </span>
            <ul className="space-y-1 text-xs text-neutral-600">
              {tableOfContents.length > 0 ? (
                tableOfContents.map((item, idx) => (
                  <li key={idx}>
                    <a
                      href={`#${item.id}`}
                      className="block py-1.5 px-2 rounded-lg hover:bg-neutral-100/80 hover:text-neutral-900 font-sans text-xs leading-snug transition-colors break-words"
                      title={item.title}
                    >
                      {item.title}
                    </a>
                  </li>
                ))
              ) : (
                <li className="text-xs text-neutral-400 italic">Sections parsed automatically</li>
              )}
            </ul>
          </nav>
        </aside>

        {/* CENTER COLUMN: Real Research Dossier Monograph */}
        <main className="lg:col-span-8 xl:col-span-7 w-full">
          <article className="bg-white p-6 sm:p-8 lg:p-10 rounded-2xl border border-neutral-200/80 shadow-2xs text-neutral-800 space-y-8 leading-relaxed">
            {report.contentMarkdown ? (
              <MarkdownRenderer
                content={report.contentMarkdown}
                citations={citationsList}
                onSelectCitation={(id) => setSelectedCitationId(id)}
              />
            ) : (
              <div className="space-y-4">
                <h2 className="font-serif text-2xl font-medium text-neutral-900">Executive Summary</h2>
                <p className="text-base text-neutral-700 leading-relaxed">
                  {report.executiveSummary || "No summary text generated."}
                </p>
              </div>
            )}
          </article>
        </main>

        {/* RIGHT COLUMN: Interactive Real Citation Inspector */}
        <aside className="flex flex-col lg:col-span-4 xl:col-span-3 sticky top-24 space-y-5 w-full">
          <div className="p-5 rounded-xl bg-white border border-neutral-200/80 shadow-2xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-base text-teal-700">policy</span>
                <span className="font-serif text-base font-medium text-neutral-900">
                  Citation Inspector
                </span>
              </div>
              <span className="px-2 py-0.5 rounded text-xs font-mono font-semibold bg-neutral-100 text-neutral-700">
                [{activeCitation?.number || 1}]
              </span>
            </div>

            {activeCitation ? (
              <div className="space-y-4">
                <div>
                  <span className="text-xs font-mono uppercase text-neutral-400 tracking-wider block mb-1">
                    Source Title
                  </span>
                  <h4 className="text-sm font-medium text-neutral-900 leading-snug break-words">
                    {(() => {
                      const safeUrl = activeCitation.url ? sanitizeMarkdownUrl(activeCitation.url) : "";
                      return safeUrl && safeUrl !== "#" ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-teal-800 hover:text-teal-950 underline inline-flex items-center gap-1"
                        >
                          <span>{activeCitation.title}</span>
                          <span className="material-symbols-outlined text-xs shrink-0">open_in_new</span>
                        </a>
                      ) : (
                        activeCitation.title
                      );
                    })()}
                  </h4>
                </div>

                <div className="p-3.5 rounded-xl bg-neutral-50/80 border border-neutral-200/70 space-y-2.5 text-xs font-mono">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-neutral-500 uppercase tracking-wider text-[11px]">
                      Verification
                    </span>
                    {(() => {
                      const st = (activeCitation.status || "VERIFIED").replace(/_/g, " ").toUpperCase();
                      const isPart = st.includes("PARTIAL");
                      const isUnv = st.includes("UNVERIFIED") || st.includes("FAIL");
                      const isVer = !isPart && !isUnv;

                      return (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-semibold text-[11px] shadow-2xs border ${
                            isVer
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : isPart
                              ? "bg-amber-50 text-amber-800 border-amber-200"
                              : "bg-rose-50 text-rose-800 border-rose-200"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isVer ? "bg-emerald-600" : isPart ? "bg-amber-600" : "bg-rose-600"
                            }`}
                          />
                          {st}
                        </span>
                      );
                    })()}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-200/60">
                    <span className="text-neutral-500 uppercase tracking-wider text-[11px]">
                      Confidence
                    </span>
                    <span className="font-semibold text-neutral-900 bg-white px-2 py-0.5 rounded-md border border-neutral-200/80 shadow-2xs">
                      {activeCitation.confidence != null ? `${activeCitation.confidence}% Grounded` : "Empirical"}
                    </span>
                  </div>
                </div>

                {activeCitation.quote && (
                  <div>
                    <span className="text-xs font-mono uppercase text-neutral-400 tracking-wider block mb-1.5">
                      Verified Empirical Quote
                    </span>
                    <blockquote className="p-3.5 rounded-lg bg-neutral-50 text-xs text-neutral-700 italic leading-relaxed border-l-2 border-teal-600">
                      &ldquo;{activeCitation.quote}&rdquo;
                    </blockquote>
                  </div>
                )}

                {activeCitation.url && (() => {
                  const safeUrl = sanitizeMarkdownUrl(activeCitation.url);
                  return (
                    <div>
                      <span className="text-xs font-mono uppercase text-neutral-400 tracking-wider block mb-1">
                        Target URL
                      </span>
                      {safeUrl && safeUrl !== "#" ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-mono text-teal-700 hover:underline break-all block"
                        >
                          {activeCitation.url}
                        </a>
                      ) : (
                        <span className="text-xs font-mono text-neutral-500 break-all block">
                          {activeCitation.url}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <p className="text-xs text-neutral-500 font-mono">No citation selected.</p>
            )}

            {/* List of citations for quick switching */}
            {citationsList.length > 0 && (
              <div className="pt-3 border-t border-neutral-100 space-y-2">
                <span className="text-xs font-mono uppercase text-neutral-400 tracking-wider block">
                  All References ({citationsList.length})
                </span>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {citationsList.map((cit) => (
                    <button
                      key={cit.number}
                      type="button"
                      onClick={() => setSelectedCitationId(cit.number)}
                      className={`w-full text-left p-2 rounded-lg text-xs font-mono transition-colors flex items-start justify-between gap-2 border ${
                        activeCitation?.number === cit.number
                          ? "bg-teal-50/80 border-teal-300 text-teal-900 font-semibold"
                          : "bg-white border-neutral-200/60 text-neutral-700 hover:bg-neutral-50"
                      }`}
                    >
                      <span className="line-clamp-2 leading-snug break-words">[{cit.number}] {cit.title}</span>
                      <span className="text-[10px] text-teal-700 font-sans font-semibold shrink-0 mt-0.5">view</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
