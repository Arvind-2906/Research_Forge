import { z } from "zod";

const DISALLOWED_URI_SCHEME_RE = /^\s*(?:javascript|data|vbscript)\s*:/i;

export const updateReportSchema = z
  .object({
    title: z.string().trim().min(1, "Report title cannot be empty").max(300).optional(),
    contentMarkdown: z
      .string()
      .min(1, "Report content cannot be empty")
      .max(500000, "Report content exceeds maximum allowed size")
      .optional(),
    executiveSummary: z
      .string()
      .max(50000, "Executive summary exceeds maximum allowed length")
      .optional()
      .nullable(),
    status: z.enum(["DRAFT", "GENERATING", "COMPLETED", "FAILED"]).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.contentMarkdown !== undefined ||
      data.executiveSummary !== undefined ||
      data.status !== undefined,
    { message: "At least one valid report field must be provided for update" }
  );

export const addCitationSchema = z
  .object({
    citationNumber: z.number().int().min(1).max(10000).optional(),
    locator: z
      .string()
      .trim()
      .max(500)
      .refine((val) => !DISALLOWED_URI_SCHEME_RE.test(val), {
        message: "Disallowed URI scheme in citation locator",
      })
      .optional()
      .nullable(),
    anchor: z.string().trim().max(500).optional().nullable(),
    citationText: z.string().trim().max(5000).optional().nullable(),
    claimId: z.string().trim().min(1).max(128).optional().nullable(),
    evidenceId: z.string().trim().min(1).max(128).optional().nullable(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(data.citationText || data.locator || data.claimId || data.evidenceId),
    {
      message: "Citation must include citationText, locator, claimId, or evidenceId",
    }
  );

export const createExportSchema = z
  .object({
    format: z.enum(["PDF", "DOCX", "MARKDOWN", "HTML"]).default("MARKDOWN"),
  })
  .strict();
