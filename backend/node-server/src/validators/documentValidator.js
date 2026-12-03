import { z } from "zod";

export const createDocumentSchema = z.object({
  workspaceId: z.string().min(1, "Workspace ID is required"),
  projectId: z.string().optional().nullable(),
  runId: z.string().optional().nullable(),
  fileName: z.string().min(1, "File name is required"),
  originalName: z.string().min(1, "Original name is required"),
  mimeType: z.string().min(1, "MIME type is required"),
  fileSize: z.number().int().positive("File size must be positive"),
  storageKey: z.string().min(1, "Storage key is required"),
  metadata: z.record(z.any()).optional().nullable(),
});

export const uploadDocumentSchema = z
  .object({
    workspaceId: z.string().optional(),
    projectId: z.string().optional().nullable(),
    runId: z.string().optional().nullable(),
    fileName: z.string().min(1, "File name is required"),
    mimeType: z.string().default("application/octet-stream"),
    fileSize: z.number().int().nonnegative().default(0),
    contentBase64: z.string().optional(),
    contentText: z.string().optional(),
  })
  .refine((d) => Boolean(d.contentBase64 || d.contentText), {
    message: "Either contentBase64 or contentText must be provided",
  });

