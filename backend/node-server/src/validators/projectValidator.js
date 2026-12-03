import { z } from "zod";

export const createProjectSchema = z
  .object({
    workspaceId: z.string().optional().nullable(),
    title: z.string().max(200).optional(),
    name: z.string().max(200).optional(),
    description: z.string().max(2000).optional().nullable(),
    settings: z.record(z.any()).optional().nullable(),
  })
  .refine((d) => Boolean((d.title || d.name || "").trim()), {
    message: "Project title is required",
    path: ["title"],
  });

export const updateProjectSchema = z.object({
  title: z.string().min(1, "Project title cannot be empty").max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  settings: z.record(z.any()).optional().nullable(),
});

