import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { assertDestructiveWorkspacePermission, assertWriteWorkspacePermission } from "../utils/rbac.js";

export class MemoryService {
  /**
   * Validates user has permission to read/write/delete a specific memory
   */
  static async validateMemoryAccess(memoryId, userId, { mode = "read" } = {}) {
    const memory = await prisma.researchMemory.findUnique({
      where: { id: memoryId },
      include: {
        workspace: {
          include: { members: { where: { userId } } },
        },
        project: {
          include: {
            workspace: {
              include: { members: { where: { userId } } },
            },
          },
        },
      },
    });

    if (!memory) {
      throw new AppError("Memory not found", 404, "MEMORY_NOT_FOUND");
    }

    if (memory.scope === "USER") {
      if (memory.userId !== userId && memory.createdById !== userId) {
        throw new AppError("Access denied to this user memory", 403, "MEMORY_FORBIDDEN");
      }
    } else if (memory.scope === "WORKSPACE") {
      const ws = memory.workspace;
      if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
        throw new AppError("Access denied to this workspace memory", 403, "MEMORY_FORBIDDEN");
      }
      if (mode === "write") {
        assertWriteWorkspacePermission({ workspace: ws, userId, resourceLabel: "workspace memory" });
      } else if (mode === "delete") {
        assertDestructiveWorkspacePermission({
          workspace: ws,
          userId,
          creatorId: memory.createdById,
          allowCreator: true,
          resourceLabel: "workspace memory",
        });
      }
    } else if (memory.scope === "PROJECT") {
      const ws = memory.project?.workspace;
      if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
        throw new AppError("Access denied to this project memory", 403, "MEMORY_FORBIDDEN");
      }
      if (mode === "write") {
        assertWriteWorkspacePermission({ workspace: ws, userId, resourceLabel: "project memory" });
      } else if (mode === "delete") {
        assertDestructiveWorkspacePermission({
          workspace: ws,
          userId,
          creatorId: memory.createdById,
          allowCreator: true,
          resourceLabel: "project memory",
        });
      }
    }

    return memory;
  }

  /**
   * Creates a new scoped research memory
   */
  static async createMemory(userId, data) {
    // Validate scope-specific authorization
    if (data.scope === "WORKSPACE") {
      if (!data.workspaceId) {
        throw new AppError("Workspace ID is required for WORKSPACE scope memory", 400, "MISSING_WORKSPACE_ID");
      }
      const ws = await prisma.workspace.findUnique({
        where: { id: data.workspaceId },
        include: { members: { where: { userId } } },
      });
      if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
        throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
      }
      assertWriteWorkspacePermission({ workspace: ws, userId, resourceLabel: "workspace memory" });
    } else if (data.scope === "PROJECT") {
      if (!data.projectId) {
        throw new AppError("Project ID is required for PROJECT scope memory", 400, "MISSING_PROJECT_ID");
      }
      const project = await prisma.researchProject.findUnique({
        where: { id: data.projectId },
        include: {
          workspace: {
            include: { members: { where: { userId } } },
          },
        },
      });
      if (!project || (project.workspace.ownerId !== userId && project.workspace.members.length === 0)) {
        throw new AppError("Access denied to this project", 403, "PROJECT_FORBIDDEN");
      }
      if (data.workspaceId && data.workspaceId !== project.workspaceId) {
        throw new AppError("Project does not belong to the specified workspace", 403, "PROJECT_FORBIDDEN");
      }
      assertWriteWorkspacePermission({
        workspace: project.workspace,
        userId,
        resourceLabel: "project memory",
      });
      data.workspaceId = project.workspaceId;
    }

    // Try AI Engine for embedding and consolidation
    try {
      const aiPayload = {
        content: data.content,
        scope: data.scope,
        memory_type: data.type,
        workspace_id: data.workspaceId || null,
        project_id: data.projectId || null,
        user_id: data.scope === "USER" ? userId : null,
        created_by_id: userId,
        snapshot_id: data.snapshotId || null,
        metadata: data.metadata || {},
      };
      const aiResponse = await AIEngineClient.post("/api/v1/memory", aiPayload);
      if (aiResponse?.id) {
        return aiResponse;
      }
    } catch (e) {
      // Fallback to direct Prisma creation if AI engine is temporarily unreachable
    }

    return await prisma.researchMemory.create({
      data: {
        content: data.content,
        type: data.type,
        scope: data.scope,
        workspaceId: data.workspaceId || null,
        projectId: data.projectId || null,
        userId: data.scope === "USER" ? userId : null,
        createdById: userId,
        metadata: data.metadata || {},
      },
    });
  }

  /**
   * Lists memories respecting permissions and scopes
   */
  static async listMemories(userId, query) {
    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    const where = {
      OR: [
        { scope: "USER", userId },
        {
          scope: "WORKSPACE",
          workspace: {
            OR: [{ ownerId: userId }, { members: { some: { userId } } }],
          },
        },
        {
          scope: "PROJECT",
          project: {
            workspace: {
              OR: [{ ownerId: userId }, { members: { some: { userId } } }],
            },
          },
        },
      ],
      ...(query.scope ? { scope: query.scope } : {}),
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.type ? { type: query.type } : {}),
    };

    const [total, memories] = await Promise.all([
      prisma.researchMemory.count({ where }),
      prisma.researchMemory.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    return formatPaginatedResponse(memories, total, page, limit);
  }

  /**
   * Retrieves single memory by ID
   */
  static async getMemoryById(memoryId, userId) {
    const memory = await this.validateMemoryAccess(memoryId, userId);
    return memory;
  }

  /**
   * Updates memory content and metadata
   */
  static async updateMemory(memoryId, userId, data) {
    await this.validateMemoryAccess(memoryId, userId, { mode: "write" });

    try {
      const aiResponse = await AIEngineClient.patch(`/api/v1/memory/${memoryId}`, data);
      if (aiResponse?.id) {
        return aiResponse;
      }
    } catch (e) {
      // Fallback to direct Prisma update
    }

    return await prisma.researchMemory.update({
      where: { id: memoryId },
      data: {
        content: data.content,
        metadata: data.metadata || undefined,
      },
    });
  }

  /**
   * Deletes a memory record
   */
  static async deleteMemory(memoryId, userId) {
    await this.validateMemoryAccess(memoryId, userId, { mode: "delete" });

    try {
      await AIEngineClient.delete(`/api/v1/memory/${memoryId}`);
    } catch (e) {
      // Fallback
    }

    await prisma.researchMemory.delete({
      where: { id: memoryId },
    });

    return { success: true, message: "Memory deleted successfully" };
  }

  /**
   * Semantic vector search across memories with strict tenant isolation
   */
  static async searchMemories(userId, searchParams) {
    if (!userId) {
      throw new AppError("Authentication required", 401, "UNAUTHORIZED");
    }

    const requestedScope = searchParams.scope || null;
    let resolvedWorkspaceId = searchParams.workspaceId || null;
    const resolvedProjectId = searchParams.projectId || null;
    let authorizedWorkspaceIds = null;

    if (resolvedProjectId) {
      const project = await prisma.researchProject.findUnique({
        where: { id: resolvedProjectId },
        include: {
          workspace: {
            include: { members: { where: { userId } } },
          },
        },
      });
      if (!project) {
        throw new AppError("Research project not found", 404, "PROJECT_NOT_FOUND");
      }
      const ws = project.workspace;
      if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
        throw new AppError("Access denied to this project", 403, "PROJECT_FORBIDDEN");
      }
      if (resolvedWorkspaceId && resolvedWorkspaceId !== project.workspaceId) {
        throw new AppError("Project does not belong to the specified workspace", 403, "PROJECT_FORBIDDEN");
      }
      resolvedWorkspaceId = project.workspaceId;
      authorizedWorkspaceIds = [project.workspaceId];
    } else if (resolvedWorkspaceId) {
      const ws = await prisma.workspace.findUnique({
        where: { id: resolvedWorkspaceId },
        include: { members: { where: { userId } } },
      });
      if (!ws) {
        throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
      }
      if (ws.ownerId !== userId && ws.members.length === 0) {
        throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
      }
      authorizedWorkspaceIds = [ws.id];
    } else if (requestedScope !== "USER") {
      const userWorkspaces = await prisma.workspace.findMany({
        where: {
          OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        },
        select: { id: true },
      });
      authorizedWorkspaceIds = userWorkspaces.map((w) => w.id);
      if (
        (requestedScope === "WORKSPACE" || requestedScope === "PROJECT") &&
        authorizedWorkspaceIds.length === 0
      ) {
        return [];
      }
    }

    const payload = {
      query: searchParams.query,
      scope: requestedScope,
      workspace_id: resolvedWorkspaceId,
      project_id: resolvedProjectId,
      user_id: !resolvedWorkspaceId && !resolvedProjectId ? userId : null,
      workspace_ids:
        !resolvedWorkspaceId && !resolvedProjectId && requestedScope !== "USER"
          ? authorizedWorkspaceIds
          : null,
      memory_type: searchParams.type || null,
      top_k: searchParams.topK || 5,
    };

    try {
      return await AIEngineClient.post("/api/v1/memory/search", payload);
    } catch (e) {
      // Tenant-isolated keyword search fallback via Prisma if AI engine unavailable
      let tenantWhere;
      if (resolvedProjectId) {
        tenantWhere = {
          projectId: resolvedProjectId,
          workspaceId: resolvedWorkspaceId,
          ...(requestedScope ? { scope: requestedScope } : {}),
        };
      } else if (resolvedWorkspaceId) {
        tenantWhere = {
          workspaceId: resolvedWorkspaceId,
          ...(requestedScope ? { scope: requestedScope } : {}),
        };
      } else if (requestedScope === "USER") {
        tenantWhere = { scope: "USER", userId };
      } else if (requestedScope === "WORKSPACE" || requestedScope === "PROJECT") {
        tenantWhere = {
          scope: requestedScope,
          workspaceId: { in: authorizedWorkspaceIds || [] },
        };
      } else {
        tenantWhere = {
          OR: [
            { scope: "USER", userId },
            ...(authorizedWorkspaceIds && authorizedWorkspaceIds.length > 0
              ? [
                  {
                    scope: { in: ["WORKSPACE", "PROJECT"] },
                    workspaceId: { in: authorizedWorkspaceIds },
                  },
                ]
              : []),
          ],
        };
      }

      return await prisma.researchMemory.findMany({
        where: {
          AND: [
            tenantWhere,
            { content: { contains: searchParams.query, mode: "insensitive" } },
            ...(searchParams.type ? [{ type: searchParams.type }] : []),
            { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
          ],
        },
        take: searchParams.topK || 5,
      });
    }
  }
}

