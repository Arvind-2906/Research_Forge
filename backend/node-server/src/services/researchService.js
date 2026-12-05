import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { logger } from "../utils/logger.js";
import { WorkspaceService } from "./workspaceService.js";
import { KnowledgeGraphService } from "./knowledgeGraphService.js";
import { UNASSIGNED_PROJECT_TITLE } from "./projectService.js";
import { assertDestructiveWorkspacePermission, assertWriteWorkspacePermission } from "../utils/rbac.js";

export class ResearchService {
  /**
   * Validates user has access to the workspace owning the run
   */
  static async validateRunAccess(runId, userId) {
    const run = await prisma.researchRun.findUnique({
      where: { id: runId },
      include: {
        project: {
          include: {
            workspace: {
              include: {
                members: { where: { userId } },
              },
            },
          },
        },
      },
    });

    if (!run) {
      throw new AppError("Research run not found", 404, "RUN_NOT_FOUND");
    }

    const ws = run.project?.workspace;
    const isOwner = ws?.ownerId === userId;
    const isMember = ws?.members?.length > 0;
    const isRequester = run.requestedById === userId;

    if (!isOwner && !isMember && !isRequester) {
      throw new AppError("Access denied to this research run", 403, "RUN_FORBIDDEN");
    }

    return { run, workspace: ws };
  }

  /**
   * Creates a new research run
   */
  static async createRun(userId, data) {
    let projectId = data.projectId;
    let project = null;

    if (projectId) {
      project = await prisma.researchProject.findUnique({
        where: { id: projectId },
        include: {
          workspace: {
            include: { members: { where: { userId } } },
          },
        },
      });
    }

    if (!project) {
      const userWorkspace = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
      const existingProject = await prisma.researchProject.findFirst({
        where: {
          workspaceId: userWorkspace.id,
          title: { not: UNASSIGNED_PROJECT_TITLE },
        },
        include: { workspace: { include: { members: { where: { userId } } } } },
      });

      if (existingProject) {
        project = existingProject;
        projectId = existingProject.id;
      } else {
        project = await prisma.researchProject.create({
          data: {
            title: "Primary Research & Synthesis",
            description: "Default workspace research project",
            workspaceId: userWorkspace.id,
            createdById: userId,
          },
          include: { workspace: { include: { members: { where: { userId } } } } },
        });
        projectId = project.id;
      }
    }

    const ws = project.workspace;
    assertWriteWorkspacePermission({
      workspace: ws,
      userId,
      resourceLabel: "research run",
    });

    const attachedDocIds = Array.isArray(data.documentIds)
      ? data.documentIds.filter((id) => typeof id === "string" && id.trim().length > 0)
      : [];

    const attachedDocs =
      attachedDocIds.length > 0
        ? await prisma.documentAsset.findMany({
          where: {
            id: { in: attachedDocIds },
            workspaceId: ws.id,
          },
        })
        : [];

    const run = await prisma.$transaction(async (tx) => {
      const created = await tx.researchRun.create({
        data: {
          projectId: projectId,
          question: data.question,
          status: "RUNNING",
          configuration: {
            ...(data.configuration || {}),
            ...(attachedDocs.length > 0 ? { hasAttachedDocuments: true, attachedDocumentCount: attachedDocs.length } : {}),
          },
          requestedById: userId,
        },
        include: {
          requestedBy: {
            select: { id: true, name: true, email: true },
          },
        },
      });

      if (attachedDocs.length > 0) {
        await tx.documentAsset.updateMany({
          where: { id: { in: attachedDocs.map((d) => d.id) } },
          data: {
            runId: created.id,
            projectId: projectId,
          },
        });

        for (const doc of attachedDocs) {
          const docMeta = doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
          if (docMeta.sourceId) {
            await tx.researchRunSource.upsert({
              where: {
                runId_sourceId: {
                  runId: created.id,
                  sourceId: docMeta.sourceId,
                },
              },
              update: {
                snapshotId: docMeta.snapshotId || null,
                discoveryMethod: "DOCUMENT_UPLOAD",
              },
              create: {
                runId: created.id,
                sourceId: docMeta.sourceId,
                snapshotId: docMeta.snapshotId || null,
                discoveryMethod: "DOCUMENT_UPLOAD",
                relevanceScore: 1.0,
              },
            });
          }
        }
      }

      // Create initial audit events
      await tx.researchEvent.create({
        data: {
          runId: created.id,
          sequence: 1,
          eventType: "run.created",
          message: `Research run initiated for: "${data.question}"`,
          payload: { question: data.question, configuration: data.configuration },
        },
      });

      await tx.researchEvent.create({
        data: {
          runId: created.id,
          sequence: 2,
          eventType: "agent.dispatched",
          message: `Orchestrating autonomous literature retrieval and hypothesis deconstruction across academic registries.`,
          payload: { agent: "Lead Orchestrator", status: "ACTIVE" },
        },
      });

      // Create initial ResearchPlan so GET /api/plans/:runId succeeds immediately
      const plan = await tx.researchPlan.create({
        data: {
          runId: created.id,
          version: 1,
          status: "APPROVED",
          objective: data.question,
          content: {
            strategy: `Multi-stage autonomous research plan for: "${data.question}". Deconstruct core hypotheses, query academic and clinical registries via Tavily/Exa, verify claims against primary sources, and generate decision dossier.`,
            budgetEstimate: 1.25,
            timeEstimateMinutes: 8,
          },
        },
      });

      // Create structured initial tasks
      await tx.researchTask.createMany({
        data: [
          {
            planId: plan.id,
            runId: created.id,
            title: "Hypothesis Formulation & Deconstruction",
            description: "Formulate sub-questions, primary constraints, and search strategies.",
            assignedAgent: "Lead Orchestrator",
            status: "COMPLETED",
            priority: 1,
          },
          {
            planId: plan.id,
            runId: created.id,
            title: "Literature Retrieval & Primary Source Discovery",
            description: "Query scholarly registries, clinical databases, and regulatory archives.",
            assignedAgent: "Web Researcher",
            status: "RUNNING",
            priority: 2,
          },
          {
            planId: plan.id,
            runId: created.id,
            title: "Claim Extraction & Contradiction Verification",
            description: "Extract verifiable claims and assess methodological confidence.",
            assignedAgent: "Evidence Extractor",
            status: "PENDING",
            priority: 3,
          },
          {
            planId: plan.id,
            runId: created.id,
            title: "Final Synthesis & Decision Dossier Generation",
            description: "Synthesize findings into decision-grade research report.",
            assignedAgent: "Synthesis Writer",
            status: "PENDING",
            priority: 4,
          },
        ],
      });

      return created;
    });

    // ONLY when documents were attached at formulation: connect TOPIC -> SOURCE in Knowledge Graph before execution
    if (attachedDocs.length > 0) {
      try {
        const topicName = (run.question || "Research Topic").slice(0, 120);
        let topicNode = await prisma.knowledgeNode.findFirst({
          where: {
            workspaceId: ws.id,
            type: "TOPIC",
            OR: [
              { metadata: { path: ["runId"], equals: run.id } },
              { name: { equals: topicName, mode: "insensitive" } },
            ],
          },
        });
        if (!topicNode) {
          topicNode = await prisma.knowledgeNode.create({
            data: {
              workspaceId: ws.id,
              name: topicName,
              type: "TOPIC",
              description: run.question,
              metadata: { runId: run.id, projectId },
            },
          });
        }

        for (const doc of attachedDocs) {
          const docMeta = doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
          let srcNode = await prisma.knowledgeNode.findFirst({
            where: {
              workspaceId: ws.id,
              type: "SOURCE",
              OR: [
                { metadata: { path: ["documentId"], equals: doc.id } },
                { name: { equals: (doc.originalName || doc.fileName || "").slice(0, 120), mode: "insensitive" } },
              ],
            },
          });
          if (!srcNode) {
            srcNode = await prisma.knowledgeNode.create({
              data: {
                workspaceId: ws.id,
                name: (doc.originalName || doc.fileName || "Uploaded Document").slice(0, 120),
                type: "SOURCE",
                description: `Uploaded Document (${docMeta.totalChunks || 0} vector chunks indexed)`,
                metadata: {
                  documentId: doc.id,
                  sourceId: docMeta.sourceId,
                  runId: run.id,
                },
              },
            });
          }

          await prisma.knowledgeEdge.upsert({
            where: {
              sourceNodeId_targetNodeId_relationship: {
                sourceNodeId: topicNode.id,
                targetNodeId: srcNode.id,
                relationship: "REFERENCES",
              },
            },
            update: {},
            create: {
              sourceNodeId: topicNode.id,
              targetNodeId: srcNode.id,
              relationship: "REFERENCES",
              description: "Document attached at research formulation",
            },
          });

          await KnowledgeGraphService.linkSourceNodeToRelatedNodes(ws.id, srcNode, run.question);
        }
      } catch (kgErr) {
        logger.debug(`[ResearchService] Non-fatal attached-doc KG link: ${kgErr.message}`);
      }
    }

    // Asynchronously dispatch execution to Python AI Engine
    AIEngineClient.post("/api/v1/research/execute", {
      run_id: run.id,
      user_id: userId,
      config: data.configuration,
    }).catch((err) => {
      logger.warn(`[AI Engine] Execution dispatch for run ${run.id} deferred/queued: ${err.message}`);
    });

    return run;
  }

  /**
   * Lists research runs with pagination and filtering
   */
  static async listRuns(userId, query) {
    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    const where = {
      project: {
        workspace: {
          OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        },
      },
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const [total, runs] = await Promise.all([
      prisma.researchRun.count({ where }),
      prisma.researchRun.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          project: {
            select: { id: true, title: true, workspaceId: true },
          },
          requestedBy: {
            select: { id: true, name: true, email: true },
          },
          reports: {
            orderBy: { version: "desc" },
            take: 1,
            select: {
              id: true,
              metadata: true,
              _count: {
                select: { citations: true },
              },
            },
          },
          _count: {
            select: {
              plans: true,
              tasks: true,
              events: true,
              reports: true,
              runSources: true,
              claims: true,
            },
          },
        },
      }),
    ]);

    const mappedRuns = runs.map((r) => {
      const latestReport = r.reports?.[0];
      const repMeta = latestReport?.metadata || {};
      const sourcesCount =
        r._count?.runSources ||
        repMeta.sources_count ||
        latestReport?._count?.citations ||
        repMeta.citation_count ||
        0;

      const rawConf = repMeta.confidence_score ?? r.metadata?.confidence;
      const confidence =
        rawConf != null ? Math.round(rawConf <= 1 ? rawConf * 100 : rawConf) : null;

      return {
        ...r,
        project:
          r.project?.title === UNASSIGNED_PROJECT_TITLE
            ? { ...r.project, title: "Unassigned", isUnassigned: true }
            : r.project,
        title: r.question,
        sourcesCount,
        claimsCount: r._count?.claims || 0,
        confidence,
      };
    });

    return formatPaginatedResponse(mappedRuns, total, page, limit);
  }

  /**
   * Retrieves full run details
   */
  static async getRunById(runId, userId) {
    await this.validateRunAccess(runId, userId);

    const run = await prisma.researchRun.findUnique({
      where: { id: runId },
      include: {
        project: {
          select: { id: true, title: true, workspaceId: true },
        },
        requestedBy: {
          select: { id: true, name: true, email: true },
        },
        plans: {
          orderBy: { version: "desc" },
          take: 1,
        },
        _count: {
          select: {
            tasks: true,
            executions: true,
            events: true,
            runSources: true,
            claims: true,
            reports: true,
          },
        },
      },
    });

    if (!run) return null;

    return {
      ...run,
      title: run.question,
    };
  }

  /**
   * Starts or triggers execution of a run (idempotent)
   */
  static async startRun(runId, userId) {
    const { run, workspace } = await this.validateRunAccess(runId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "research run" });

    // Only block if already running AND has an active graph thread
    if ((run.status === "PLANNING" || run.status === "RUNNING") && run.graphThreadId) {
      return { run, message: "Research run is already in progress" };
    }

    if (run.status === "COMPLETED") {
      throw new AppError("Cannot start a run that has already completed", 400, "ALREADY_COMPLETED");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.researchRun.update({
        where: { id: runId },
        data: {
          status: "PLANNING",
          startedAt: run.startedAt || new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });

      const lastEvent = await tx.researchEvent.findFirst({
        where: { runId },
        orderBy: { sequence: "desc" },
      });

      await tx.researchEvent.create({
        data: {
          runId,
          sequence: (lastEvent?.sequence || 0) + 1,
          eventType: "run.started",
          message: "Research execution started.",
        },
      });

      return r;
    });

    const wsSettings =
      workspace?.settings && typeof workspace.settings === "object" ? workspace.settings : {};
    const mergedConfig = {
      ...(run.configuration && typeof run.configuration === "object" ? run.configuration : {}),
    };
    if (!mergedConfig.contradictionGate && wsSettings.contradictionGate) {
      mergedConfig.contradictionGate = wsSettings.contradictionGate;
    }

    // Notify Python AI Engine asynchronously
    AIEngineClient.post("/api/v1/research/execute", {
      run_id: runId,
      user_id: userId,
      config: mergedConfig,
    }).catch((err) => {
      logger.warn(`[AI Engine] Notification for run ${runId} deferred/queued: ${err.message}`);
    });

    return { run: updated, message: "Research run execution initiated" };
  }

  /**
   * Pauses an active run
   */
  static async pauseRun(runId, userId) {
    const { workspace } = await this.validateRunAccess(runId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "research run" });

    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.researchRun.update({
        where: { id: runId },
        data: {
          status: "PAUSED",
          pausedAt: new Date(),
        },
      });

      const lastEvent = await tx.researchEvent.findFirst({
        where: { runId },
        orderBy: { sequence: "desc" },
      });

      await tx.researchEvent.create({
        data: {
          runId,
          sequence: (lastEvent?.sequence || 0) + 1,
          eventType: "run.paused",
          message: "Research execution paused by user.",
        },
      });

      return r;
    });

    AIEngineClient.post(`/api/v1/research/${runId}/pause`).catch((err) => {
      logger.warn(`[AI Engine] Pause call for run ${runId} deferred: ${err.message}`);
    });

    return updated;
  }

  /**
   * Resumes a paused run
   */
  static async resumeRun(runId, userId, options = {}) {
    const { workspace } = await this.validateRunAccess(runId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "research run" });

    const notes = typeof options?.notes === "string" ? options.notes.trim() : "";
    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.researchRun.update({
        where: { id: runId },
        data: {
          status: "RUNNING",
          pausedAt: null,
        },
      });

      const lastEvent = await tx.researchEvent.findFirst({
        where: { runId },
        orderBy: { sequence: "desc" },
      });

      await tx.researchEvent.create({
        data: {
          runId,
          sequence: (lastEvent?.sequence || 0) + 1,
          eventType: "run.resumed",
          message: notes
            ? `Research execution resumed with reviewer guidance: ${notes}`
            : "Research execution resumed.",
          payload: notes ? { notes } : undefined,
        },
      });

      return r;
    });

    const aiPayload = notes || options?.action
      ? { approved: true, notes, action: options.action || "proceed" }
      : undefined;

    AIEngineClient.post(`/api/v1/research/${runId}/resume`, aiPayload).catch((err) => {
      logger.warn(`[AI Engine] Resume call for run ${runId} deferred: ${err.message}`);
    });

    return updated;
  }

  /**
   * Cancels a research run
   */
  static async cancelRun(runId, userId) {
    const { workspace } = await this.validateRunAccess(runId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "research run" });

    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.researchRun.update({
        where: { id: runId },
        data: {
          status: "CANCELLED",
          completedAt: new Date(),
        },
      });

      const lastEvent = await tx.researchEvent.findFirst({
        where: { runId },
        orderBy: { sequence: "desc" },
      });

      await tx.researchEvent.create({
        data: {
          runId,
          sequence: (lastEvent?.sequence || 0) + 1,
          eventType: "run.cancelled",
          message: "Research execution cancelled by user.",
        },
      });

      return r;
    });

    AIEngineClient.post(`/api/v1/research/${runId}/cancel`).catch((err) => {
      logger.warn(`[AI Engine] Cancel call for run ${runId} deferred: ${err.message}`);
    });

    return updated;
  }

  /**
   * Retries a failed or cancelled run
   */
  static async retryRun(runId, userId) {
    const { workspace } = await this.validateRunAccess(runId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "research run" });

    const updated = await prisma.researchRun.update({
      where: { id: runId },
      data: {
        status: "QUEUED",
        errorCode: null,
        errorMessage: null,
        completedAt: null,
      },
    });

    return this.startRun(runId, userId);
  }

  /**
   * Retrieves ordered research events
   */
  static async getRunEvents(runId, userId, query) {
    await this.validateRunAccess(runId, userId);
    const { page, limit, skip } = getPaginationParams(query);

    const where = {
      runId,
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.eventType ? { eventType: query.eventType } : {}),
    };

    const total = await prisma.researchEvent.count({ where });
    const events = await prisma.researchEvent.findMany({
      where,
      skip,
      take: limit,
      orderBy: { sequence: "asc" },
    });

    return formatPaginatedResponse(events, total, page, limit);
  }

  /**
   * Retrieves tasks and dependencies for a run
   */
  static async getRunTasks(runId, userId) {
    await this.validateRunAccess(runId, userId);

    return prisma.researchTask.findMany({
      where: { runId },
      include: {
        dependencies: {
          include: {
            dependsOn: { select: { id: true, title: true, status: true } },
          },
        },
        dependents: {
          include: {
            task: { select: { id: true, title: true, status: true } },
          },
        },
      },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    });
  }

  /**
   * Retrieves agent execution records for a run
   */
  static async getRunAgents(runId, userId) {
    await this.validateRunAccess(runId, userId);

    return prisma.agentExecution.findMany({
      where: { runId },
      orderBy: { sequence: "asc" },
    });
  }

  /**
   * Retrieves sources discovered or extracted for a run
   */
  static async getRunSources(runId, userId) {
    await this.validateRunAccess(runId, userId);

    return prisma.researchRunSource.findMany({
      where: { runId },
      include: {
        source: {
          include: {
            snapshots: { take: 1, orderBy: { createdAt: "desc" } },
            _count: { select: { snapshots: true, runSources: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * Retrieves extracted claims and linked evidence for a run
   */
  static async getRunEvidence(runId, userId) {
    await this.validateRunAccess(runId, userId);

    return prisma.researchClaim.findMany({
      where: { runId },
      include: {
        evidenceLinks: {
          include: {
            evidence: {
              include: {
                snapshot: {
                  include: { source: { select: { id: true, title: true, url: true } } },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Retrieves the final report and citations for a run
   */
  static async getRunReport(runId, userId) {
    await this.validateRunAccess(runId, userId);

    const report = await prisma.researchReport.findFirst({
      where: { runId },
      orderBy: { version: "desc" },
      include: {
        citations: {
          include: {
            evidence: {
              select: { id: true, supportingQuote: true, confidence: true },
            },
            claim: {
              select: { id: true, claim: true, status: true },
            },
          },
          orderBy: { citationNumber: "asc" },
        },
        exports: true,
      },
    });

    if (!report) {
      return null;
    }

    return {
      ...report,
      exports: (report.exports || []).map((ex) => ({
        ...ex,
        fileSize: ex.fileSize != null ? Number(ex.fileSize) : null,
      })),
    };
  }

  /**
   * Deletes a single research run (OWNER, ADMIN, or run creator; VIEWER denied)
   */
  static async deleteRun(runId, userId) {
    const { run, workspace } = await this.validateRunAccess(runId, userId);
    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      creatorId: run.requestedById,
      allowCreator: true,
      resourceLabel: "research run",
    });
    return prisma.researchRun.delete({
      where: { id: runId },
    });
  }

  /**
   * Deletes all research runs inside an explicitly specified workspace (OWNER or ADMIN only)
   */
  static async deleteAllRuns(userId, workspaceId) {
    if (!workspaceId || typeof workspaceId !== "string" || workspaceId === "ws_default_01") {
      throw new AppError(
        "An explicit workspaceId is required to delete workspace runs",
        400,
        "MISSING_WORKSPACE_ID"
      );
    }

    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: { members: { where: { userId } } },
    });

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      allowCreator: false,
      resourceLabel: "workspace research runs",
    });

    return prisma.researchRun.deleteMany({
      where: {
        project: { workspaceId },
      },
    });
  }
}
