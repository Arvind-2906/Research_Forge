import { MCPService } from "../services/mcpService.js";
import { mcpQuerySchema, executeMcpToolSchema } from "../validators/mcpValidator.js";

export class MCPController {
  static async getServers(req, res, next) {
    try {
      const validated = mcpQuerySchema.parse(req.query);
      const workspaceId = req.headers["x-workspace-id"] || validated.workspaceId;
      const servers = await MCPService.listServers(workspaceId, req.user.id);
      res.json({
        success: true,
        data: servers,
        error: null,
      });
    } catch (error) {
      next(error);
    }
  }

  static async getTools(req, res, next) {
    try {
      const validated = mcpQuerySchema.parse(req.query);
      const workspaceId = req.headers["x-workspace-id"] || validated.workspaceId;
      const tools = await MCPService.listTools(workspaceId, req.user.id, validated.serverId);
      res.json({
        success: true,
        data: tools,
        error: null,
      });
    } catch (error) {
      next(error);
    }
  }

  static async executeTool(req, res, next) {
    try {
      const validated = executeMcpToolSchema.parse(req.body || {});
      const workspaceId = req.headers["x-workspace-id"] || validated.workspaceId;
      const result = await MCPService.executeTool({
        toolName: validated.toolName,
        arguments: validated.arguments,
        parameters: validated.parameters,
        runId: validated.runId,
        userId: req.user.id,
        workspaceId,
      });
      res.json({
        success: true,
        data: result,
        error: null,
      });
    } catch (error) {
      next(error);
    }
  }

  static async getCalls(req, res, next) {
    try {
      const validated = mcpQuerySchema.parse(req.query);
      const workspaceId = req.headers["x-workspace-id"] || validated.workspaceId;
      const offset = (validated.page - 1) * validated.limit;

      const result = await MCPService.listToolCalls(workspaceId, req.user.id, {
        limit: validated.limit,
        offset,
        toolName: validated.toolName,
        status: validated.status,
      });
      res.json({
        success: true,
        data: result.calls,
        pagination: {
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: Math.ceil(result.total / validated.limit),
        },
        error: null,
      });
    } catch (error) {
      next(error);
    }
  }
}

