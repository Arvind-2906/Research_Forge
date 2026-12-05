import { z } from "zod";

export const mcpQuerySchema = z.object({
  workspaceId: z.string().min(1).max(120).optional(),
  serverId: z.string().min(1).max(120).optional(),
  toolName: z.string().min(1).max(120).optional(),
  status: z.string().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const executeMcpToolSchema = z.object({
  toolName: z.string().min(1, "Tool name is required").max(120),
  arguments: z.record(z.any()).optional(),
  parameters: z.record(z.any()).optional(),
  runId: z.string().min(1).max(120).optional().nullable(),
  serverId: z.string().min(1).max(120).optional().nullable(),
  workspaceId: z.string().min(1).max(120).optional().nullable(),
});
