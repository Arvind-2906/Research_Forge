"use client";

import React, { useEffect } from "react";

/**
 * Editorial confirmation dialog aligned with ResearchForge's UI design system.
 */
export default function ConfirmModal({
  open,
  title = "Confirm Action",
  description = "Are you sure you want to proceed?",
  itemLabel = "",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "danger", // "danger" | "warning" | "neutral"
  loading = false,
  onConfirm,
  onCancel,
}) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && !loading && onCancel) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const isDanger = variant === "danger";
  const isWarning = variant === "warning";

  const iconBg = isDanger
    ? "bg-red-50 text-red-600 border-red-200/70"
    : isWarning
    ? "bg-amber-50 text-amber-700 border-amber-200/70"
    : "bg-neutral-100 text-neutral-700 border-neutral-200";

  const confirmBtnCls = isDanger
    ? "bg-red-600 hover:bg-red-700 text-white border-red-600"
    : isWarning
    ? "bg-amber-600 hover:bg-amber-700 text-white border-amber-600"
    : "bg-[#121316] hover:bg-neutral-800 text-white border-[#121316]";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/35 backdrop-blur-[2px] p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={() => !loading && onCancel && onCancel()}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-[#faf9f5] border border-neutral-200/90 shadow-2xl p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <div
            className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${iconBg}`}
          >
            <span className="material-symbols-outlined text-[20px]">
              {isDanger ? "delete_forever" : isWarning ? "warning" : "help"}
            </span>
          </div>
          <div className="space-y-1.5 min-w-0">
            <h3
              id="confirm-modal-title"
              className="font-serif text-xl font-normal text-neutral-900 leading-snug"
            >
              {title}
            </h3>
            <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed font-light">
              {description}
            </p>
          </div>
        </div>

        {itemLabel && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white border border-neutral-200/80 text-xs text-neutral-800 font-medium line-clamp-2 shadow-2xs">
            {itemLabel}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-neutral-200/70">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="px-4 py-2 rounded-lg bg-white border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50 transition-colors disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`px-4 py-2 rounded-lg border text-xs font-medium transition-colors shadow-xs flex items-center gap-1.5 disabled:opacity-60 ${confirmBtnCls}`}
          >
            {loading && (
              <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
            )}
            <span>{loading ? "Processing..." : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
