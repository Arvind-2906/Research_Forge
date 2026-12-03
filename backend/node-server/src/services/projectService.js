import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { WorkspaceService } from "./workspaceService.js";

export class ProjectService {
  /**
   * Helper to ensure user has access to a project's parent workspace
   */
  static async validateProjectAccess(projectId, userId, requiredRoles = []) {
    const project = await prisma.researchProject.findUnique({
      where: { id: projectId },
      include: {
        workspace: {
          include: {
            members: { where: { userId } },
          },
        },
      },
    });

    if (!project) {
      throw new AppError("Research project not found", 404, "PROJECT_NOT_FOUND");
    }

    const isOwner = project.workspace.ownerId === userId;
    const member = project.workspace.members[0];

    if (!isOwner && !member) {
      throw new AppError("Access denied to this project", 403, "PROJECT_FORBIDDEN");
    }

    const effectiveRole = isOwner ? "OWNER" : member.role;
    if (requiredRoles.length > 0 && !requiredRoles.includes(effectiveRole)) {
      throw new AppError(
        `Insufficient role. Required: ${requiredRoles.join(", ")}`,
        403,
        "INSUFFICIENT_ROLE"
      );
    }

    return { project, effectiveRole };
  }

  /**
   * Computes normalized run/source/document counts for a project record
   */
  static formatProjectWithCounts(p) {
    const runsCount = p._count?.runs ?? (Array.isArray(p.runs) ? p.runs.length : 0);
    const documentsCount = p._count?.documents ?? 0;

    let runSourcesSum = 0;
    for (const r of p.runs || []) {
      const rep = r.reports?.[0];
      const repMeta = rep?.metadata || {};
      const cnt = Math.max(
        r._count?.runSources || 0,
        Number(repMeta.sources_count || 0),
        rep?._count?.citations || 0
      );
      runSourcesSum += cnt;
    }

    const sourcesCount = runSourcesSum + documentsCount;
    const { runs: _runs, ...rest } = p;

    return {
      ...rest,
      name: p.title,
      runsCount,
      sourcesCount,
      documentsCount,
      corpusCount: documentsCount,
    };
  }

  /**
   * Lists projects in a workspace with search, filtering, and pagination
   */
  static async listProjects(workspaceId, userId, query = {}) {
    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    let targetWorkspaceId = workspaceId;
    if (!targetWorkspaceId || targetWorkspaceId === "ws_default_01") {
      const defaultWs = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
      targetWorkspaceId = defaultWs.id;
    }

    // Verify workspace membership
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: targetWorkspaceId, userId },
    });
    let workspace = await prisma.workspace.findUnique({ where: { id: targetWorkspaceId } });

    if (!workspace || (workspace.ownerId !== userId && !membership)) {
      const defaultWs = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
      targetWorkspaceId = defaultWs.id;
      workspace = defaultWs;
    }

    const where = {
      workspaceId: targetWorkspaceId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
          OR: [
            { title: { contains: query.search, mode: "insensitive" } },
            { description: { contains: query.search, mode: "insensitive" } },
          ],
        }
        : {}),
    };

    const [total, projects] = await Promise.all([
      prisma.researchProject.count({ where }),
      prisma.researchProject.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          createdBy: {
            select: { id: true, name: true, email: true, image: true },
          },
          runs: {
            select: {
              id: true,
              _count: { select: { runSources: true } },
              reports: {
                orderBy: { createdAt: "desc" },
                take: 1,
                select: {
                  metadata: true,
                  _count: { select: { citations: true } },
                },
              },
            },
          },
          _count: {
            select: {
              runs: true,
              documents: true,
              memories: true,
            },
          },
        },
      }),
    ]);

    const formatted = projects.map((p) => this.formatProjectWithCounts(p));
    return formatPaginatedResponse(formatted, total, page, limit);
  }

  /**
   * Creates a new research project
   */
  static async createProject(userId, data) {
    let targetWorkspaceId = data.workspaceId;
    let workspace = null;

    if (targetWorkspaceId && targetWorkspaceId !== "ws_default_01") {
      workspace = await prisma.workspace.findUnique({
        where: { id: targetWorkspaceId },
        include: {
          members: { where: { userId } },
        },
      });
    } else {
      workspace = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
      targetWorkspaceId = workspace.id;
    }

    if (!workspace || (workspace.ownerId !== userId && (workspace.members?.length || 0) === 0)) {
      throw new AppError("Access denied to create project in this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    const projectTitle = (data.title || data.name || "").trim();
    const project = await prisma.researchProject.create({
      data: {
        title: projectTitle,
        description: data.description,
        settings: data.settings || {},
        workspaceId: targetWorkspaceId,
        createdById: userId,
      },
      include: {
        createdBy: {
          select: { id: true, name: true, email: true, image: true },
        },
        _count: {
          select: {
            runs: true,
            documents: true,
            memories: true,
          },
        },
      },
    });

    return this.formatProjectWithCounts(project);
  }

  /**
   * Retrieves single project details
   */
  static async getProjectById(projectId, userId) {
    await this.validateProjectAccess(projectId, userId);

    const detailed = await prisma.researchProject.findUnique({
      where: { id: projectId },
      include: {
        createdBy: {
          select: { id: true, name: true, email: true, image: true },
        },
        workspace: {
          select: { id: true, name: true, ownerId: true },
        },
        runs: {
          select: {
            id: true,
            _count: { select: { runSources: true } },
            reports: {
              orderBy: { createdAt: "desc" },
              take: 1,
              select: {
                metadata: true,
                _count: { select: { citations: true } },
              },
            },
          },
        },
        _count: {
          select: {
            runs: true,
            documents: true,
            memories: true,
          },
        },
      },
    });

    return detailed ? this.formatProjectWithCounts(detailed) : null;
  }

  /**
   * Updates project details
   */
  static async updateProject(projectId, userId, updateData) {
  await this.validateProjectAccess(projectId, userId, ["OWNER", "ADMIN", "MEMBER"]);

  const updated = await prisma.researchProject.update({
    where: { id: projectId },
    data: {
      ...(updateData.title ? { title: updateData.title } : {}),
      ...(updateData.description !== undefined ? { description: updateData.description } : {}),
      ...(updateData.status ? { status: updateData.status } : {}),
      ...(updateData.settings ? { settings: updateData.settings } : {}),
    },
  });

  return updated;
}

  /**
   * Deletes a project
   */
  static async deleteProject(projectId, userId) {
  await this.validateProjectAccess(projectId, userId, ["OWNER", "ADMIN"]);

  await prisma.researchProject.delete({
    where: { id: projectId },
  });

  return { success: true, message: "Project deleted successfully" };
}

  /**
   * Retrieves runs for a project
   */
  static async getProjectRuns(projectId, userId, query) {
  await this.validateProjectAccess(projectId, userId);
  const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

  const where = {
    projectId,
    ...(query.status ? { status: query.status } : {}),
  };

          const total = await prisma.researchRun.count({ where });
          const runs = await prisma.researchRun.findMany({
            where,
            skip,
            take: limit,
            orderBy: { [sortBy]: sortOrder },
            include: {
              requestedBy: {
                select: { id: true, name: true, email: true, image: true },
              },
              _count: {
                select: {
                  plans: true,
                  tasks: true,
                  reports: true,
                  events: true,
                },
              },
},
    });

return formatPaginatedResponse(runs, total, page, limit);
  }

  /**
   * Retrieves reports for a project
   */
  static async getProjectReports(projectId, userId, query) {
  await this.validateProjectAccess(projectId, userId);
  const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

  const where = {
    run: { projectId },
  };

        const total = await prisma.researchReport.count({ where });
        const reports = await prisma.researchReport.findMany({
          where,
          skip,
          take: limit,
          orderBy: { [sortBy]: sortOrder },
          include: {
            run: {
              select: { id: true, question: true, status: true },
            },
  _count: {
    select: { citations: true, exports: true },
  },
},
    });

return formatPaginatedResponse(reports, total, page, limit);
  }

  /**
   * Retrieves documents associated with a project
   */
  static async getProjectDocuments(projectId, userId, query) {
  await this.validateProjectAccess(projectId, userId);
  const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

  const where = { projectId };

        const total = await prisma.documentAsset.count({ where });
        const documents = await prisma.documentAsset.findMany({
          where,
          skip,
          take: limit,
          orderBy: { [sortBy]: sortOrder },
          include: {
            uploadedBy: {
              select: { id: true, name: true, email: true },
            },
},
    });

// Convert BigInt fileSize to number for JSON response
const formattedDocs = documents.map((doc) => ({
  ...doc,
  fileSize: Number(doc.fileSize),
}));

return formatPaginatedResponse(formattedDocs, total, page, limit);
  }
}

