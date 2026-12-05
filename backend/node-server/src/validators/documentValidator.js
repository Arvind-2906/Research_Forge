import path from "path";
import { z } from "zod";

export const MAX_DOCUMENT_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB decoded binary cap
export const ALLOWED_DOCUMENT_EXTENSIONS = new Set(["pdf", "docx", "md", "markdown", "txt"]);
export const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/octet-stream",
]);

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Validates and sanitizes an uploaded filename to a safe single basename with allowed extension.
 */
export function sanitizeUploadFilename(rawName) {
  if (!rawName || typeof rawName !== "string") return null;
  if (rawName.includes("\0") || /[\\/]/.test(rawName) || rawName.includes("..")) {
    return null;
  }
  const base = path.posix.basename(rawName.trim());
  if (!base || base.length > 255) return null;

  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+/, "");
  if (!cleaned || cleaned.includes("..")) return null;

  const dotIdx = cleaned.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === cleaned.length - 1) return null;
  const ext = cleaned.slice(dotIdx + 1).toLowerCase();
  if (!ALLOWED_DOCUMENT_EXTENSIONS.has(ext)) return null;

  return cleaned;
}

/**
 * Computes exact decoded byte size from a base64 payload and validates strict base64 encoding.
 */
export function decodeAndMeasureBase64(rawBase64) {
  if (typeof rawBase64 !== "string") return { valid: false, bytes: 0 };
  const compact = rawBase64.replace(/\s+/g, "");
  if (!compact || !BASE64_PATTERN.test(compact)) {
    return { valid: false, bytes: 0 };
  }
  const buf = Buffer.from(compact, "base64");
  if (buf.length === 0) {
    return { valid: false, bytes: 0 };
  }
  return { valid: true, bytes: buf.length, buffer: buf };
}

export const createDocumentSchema = z.object({
  workspaceId: z.string().min(1, "Workspace ID is required"),
  projectId: z.string().optional().nullable(),
  runId: z.string().optional().nullable(),
  fileName: z
    .string()
    .min(1, "File name is required")
    .max(255)
    .refine((val) => sanitizeUploadFilename(val) !== null, {
      message: "Invalid or unsupported document filename",
    }),
  originalName: z.string().min(1, "Original name is required").max(255),
  mimeType: z.string().min(1, "MIME type is required"),
  fileSize: z.number().int().positive("File size must be positive").max(MAX_DOCUMENT_UPLOAD_BYTES),
  storageKey: z.string().min(1, "Storage key is required").max(500),
  metadata: z.record(z.any()).optional().nullable(),
});

export const uploadDocumentSchema = z
  .object({
    workspaceId: z.string().min(1).max(128).optional(),
    projectId: z.string().min(1).max(128).optional().nullable(),
    runId: z.string().min(1).max(128).optional().nullable(),
    fileName: z
      .string()
      .min(1, "File name is required")
      .max(255, "File name exceeds 255 characters")
      .refine((val) => sanitizeUploadFilename(val) !== null, {
        message:
          "Filename must not contain paths or disallowed characters and must use .pdf, .docx, .md, or .txt",
      }),
    mimeType: z
      .string()
      .default("application/octet-stream")
      .refine((val) => ALLOWED_DOCUMENT_MIME_TYPES.has(val.toLowerCase()), {
        message: "Unsupported document MIME type",
      }),
    fileSize: z.number().int().nonnegative().max(MAX_DOCUMENT_UPLOAD_BYTES).default(0),
    contentBase64: z.string().optional(),
    contentText: z.string().max(MAX_DOCUMENT_UPLOAD_BYTES, "Document text exceeds max size").optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (!d.contentBase64 && !d.contentText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Either contentBase64 or contentText must be provided",
      });
      return;
    }
    if (d.contentBase64) {
      const decoded = decodeAndMeasureBase64(d.contentBase64);
      if (!decoded.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentBase64"],
          message: "Malformed base64 document payload",
        });
        return;
      }
      if (decoded.bytes > MAX_DOCUMENT_UPLOAD_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentBase64"],
          message: `Decoded file exceeds maximum upload size of ${MAX_DOCUMENT_UPLOAD_BYTES} bytes`,
        });
      }
    }
  });
