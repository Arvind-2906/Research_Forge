import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { WorkspaceService } from "./workspaceService.js";
import { UNASSIGNED_PROJECT_TITLE } from "./projectService.js";

export class AnalyticsService {
  /**
   * Validates user membership or ownership in the workspace
   */
  static async validateWorkspaceAccess(workspaceId, userId) {
    let ws = null;
    if (workspaceId && workspaceId !== "ws_default_01") {
      ws = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: { members: { where: { userId } } },
      });
    }

    if (!ws) {
      ws = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
    }

    const isOwner = ws.ownerId === userId;
    const isMember = ws.members?.length > 0;

    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    return ws;
  }

  /**
   * Retrieves high-level workspace analytics summary
   */
  static async getOverview(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const projectWhere = { workspaceId: targetWorkspaceId };
    const runWhere = { project: { workspaceId: targetWorkspaceId } };

    // Sequential queries for Neon PgBouncer stability
    const totalProjects = await prisma.researchProject.count({
      where: { ...projectWhere, title: { not: UNASSIGNED_PROJECT_TITLE } },
    });
    const totalRuns = await prisma.researchRun.count({ where: runWhere });
    const totalReports = await prisma.researchReport.count({
      where: { run: runWhere },
    });
    const totalSources = await prisma.researchSource.count({
      where: { workspaceId: targetWorkspaceId },
    });
    const totalClaims = await prisma.researchClaim.count({
      where: { run: runWhere },
    });

    const tokenAgg = await prisma.lLMInvocation.aggregate({
      where: { run: runWhere },
      _sum: {
        totalTokens: true,
        promptTokens: true,
        completionTokens: true,
        estimatedCost: true,
      },
    });

    return {
      totalProjects,
      totalRuns,
      totalReports,
      totalSources,
      totalClaims,
      totalSourcesDiscovered: totalSources,
      totalClaimsVerified: totalClaims,
      tokens: {
        totalTokens: tokenAgg._sum.totalTokens || 0,
        promptTokens: tokenAgg._sum.promptTokens || 0,
        completionTokens: tokenAgg._sum.completionTokens || 0,
        estimatedCost: parseFloat(tokenAgg._sum.estimatedCost || "0"),
      },
    };
  }

  /**
   * Retrieves LLM token usage and cost analytics
   */
  static async getUsage(workspaceId, userId, filter = {}) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const where = {
      run: { project: { workspaceId: targetWorkspaceId } },
      ...(filter.fromDate || filter.toDate
        ? {
            createdAt: {
              ...(filter.fromDate ? { gte: new Date(filter.fromDate) } : {}),
              ...(filter.toDate ? { lte: new Date(filter.toDate) } : {}),
            },
          }
        : {}),
    };

    const aggregates = await prisma.lLMInvocation.aggregate({
      where,
      _sum: {
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
        estimatedCost: true,
      },
      _avg: {
        durationMs: true,
      },
      _count: {
        id: true,
      },
    });

    const recentInvocations = await prisma.lLMInvocation.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        provider: true,
        modelName: true,
        operation: true,
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
        estimatedCost: true,
        durationMs: true,
        status: true,
        createdAt: true,
      },
    });

    return {
      summary: {
        totalInvocations: aggregates._count.id || 0,
        promptTokens: aggregates._sum.promptTokens || 0,
        completionTokens: aggregates._sum.completionTokens || 0,
        totalTokens: aggregates._sum.totalTokens || 0,
        totalEstimatedCost: parseFloat(aggregates._sum.estimatedCost || "0"),
        avgDurationMs: Math.round(aggregates._avg.durationMs || 0),
      },
      recent: recentInvocations,
    };
  }

  /**
   * Retrieves research run execution metrics
   */
  static async getRunsAnalytics(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const runWhere = { project: { workspaceId: targetWorkspaceId } };

    const totalRuns = await prisma.researchRun.count({ where: runWhere });
    const completedRuns = await prisma.researchRun.count({
      where: { ...runWhere, status: "COMPLETED" },
    });
    const failedRuns = await prisma.researchRun.count({
      where: { ...runWhere, status: "FAILED" },
    });
    const runningRuns = await prisma.researchRun.count({
      where: { ...runWhere, status: "RUNNING" },
    });

    const completedWithTimestamps = await prisma.researchRun.findMany({
      where: {
        ...runWhere,
        status: "COMPLETED",
        startedAt: { not: null },
        completedAt: { not: null },
      },
      select: { startedAt: true, completedAt: true },
      take: 100,
    });

    const durations = completedWithTimestamps.map(
      (r) => r.completedAt.getTime() - r.startedAt.getTime()
    );
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;
    const maxDurationMs = durations.length > 0 ? Math.max(...durations) : 0;
    const minDurationMs = durations.length > 0 ? Math.min(...durations) : 0;

    const successRate = totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;

    return {
      totalRuns,
      statusBreakdown: {
        COMPLETED: completedRuns,
        FAILED: failedRuns,
        RUNNING: runningRuns,
        OTHER: Math.max(0, totalRuns - (completedRuns + failedRuns + runningRuns)),
      },
      successRate,
      durations: {
        avgDurationMs,
        maxDurationMs,
        minDurationMs,
      },
    };
  }

  /**
   * Retrieves agent execution performance metrics
   */
  static async getAgentsAnalytics(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const executions = await prisma.agentExecution.findMany({
      where: { run: { project: { workspaceId: targetWorkspaceId } } },
      select: {
        agentName: true,
        status: true,
        durationMs: true,
        promptTokens: true,
        completionTokens: true,
      },
    });

    const agentMap = {};
    for (const exec of executions) {
      const name = exec.agentName || "unknown";
      if (!agentMap[name]) {
        agentMap[name] = {
          agentName: name,
          totalExecutions: 0,
          completedCount: 0,
          failedCount: 0,
          totalDurationMs: 0,
          durationCount: 0,
          totalTokens: 0,
        };
      }
      agentMap[name].totalExecutions += 1;
      if (exec.status === "COMPLETED") agentMap[name].completedCount += 1;
      if (exec.status === "FAILED") agentMap[name].failedCount += 1;
      if (exec.durationMs) {
        agentMap[name].totalDurationMs += exec.durationMs;
        agentMap[name].durationCount += 1;
      }
      agentMap[name].totalTokens += (exec.promptTokens || 0) + (exec.completionTokens || 0);
    }

    const agents = Object.values(agentMap).map((a) => ({
      agentName: a.agentName,
      totalExecutions: a.totalExecutions,
      completedCount: a.completedCount,
      failedCount: a.failedCount,
      successRate:
        a.totalExecutions > 0 ? Math.round((a.completedCount / a.totalExecutions) * 100) : 0,
      avgDurationMs: a.durationCount > 0 ? Math.round(a.totalDurationMs / a.durationCount) : 0,
      totalTokens: a.totalTokens,
    }));

    return { totalExecutions: executions.length, agents };
  }

  /**
   * Retrieves model usage breakdown (Groq, OpenAI, etc.)
   */
  static async getModelsAnalytics(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const invocations = await prisma.lLMInvocation.findMany({
      where: { run: { project: { workspaceId: targetWorkspaceId } } },
      select: {
        provider: true,
        modelName: true,
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
        estimatedCost: true,
        durationMs: true,
        status: true,
      },
    });

    const modelMap = {};
    for (const inv of invocations) {
      const key = `${inv.provider}:${inv.modelName}`;
      if (!modelMap[key]) {
        modelMap[key] = {
          provider: inv.provider,
          modelName: inv.modelName,
          invocationsCount: 0,
          totalTokens: 0,
          totalCost: 0,
          totalDurationMs: 0,
          durationCount: 0,
          failedCount: 0,
        };
      }
      modelMap[key].invocationsCount += 1;
      modelMap[key].totalTokens += inv.totalTokens || 0;
      modelMap[key].totalCost += parseFloat(inv.estimatedCost || "0");
      if (inv.durationMs) {
        modelMap[key].totalDurationMs += inv.durationMs;
        modelMap[key].durationCount += 1;
      }
      if (inv.status === "FAILED") modelMap[key].failedCount += 1;
    }

    const models = Object.values(modelMap).map((m) => ({
      provider: m.provider,
      modelName: m.modelName,
      invocationsCount: m.invocationsCount,
      totalTokens: m.totalTokens,
      totalCost: parseFloat(m.totalCost.toFixed(6)),
      avgDurationMs: m.durationCount > 0 ? Math.round(m.totalDurationMs / m.durationCount) : 0,
      failedCount: m.failedCount,
    }));

    return { totalInvocations: invocations.length, models };
  }

  /**
   * Retrieves MCP tool call analytics
   */
  static async getMcpAnalytics(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const calls = await prisma.mCPToolCall.findMany({
      where: { run: { project: { workspaceId: targetWorkspaceId } } },
      select: {
        toolName: true,
        status: true,
        durationMs: true,
        server: { select: { name: true } },
      },
    });

    const toolMap = {};
    for (const c of calls) {
      const name = c.toolName || "unknown";
      if (!toolMap[name]) {
        toolMap[name] = {
          toolName: name,
          serverName: c.server?.name || "Local",
          totalCalls: 0,
          completedCount: 0,
          failedCount: 0,
          totalDurationMs: 0,
          durationCount: 0,
        };
      }
      toolMap[name].totalCalls += 1;
      if (c.status === "SUCCESS" || c.status === "COMPLETED") toolMap[name].completedCount += 1;
      if (c.status === "FAILED") toolMap[name].failedCount += 1;
      if (c.durationMs) {
        toolMap[name].totalDurationMs += c.durationMs;
        toolMap[name].durationCount += 1;
      }
    }

    const tools = Object.values(toolMap).map((t) => ({
      toolName: t.toolName,
      serverName: t.serverName,
      totalCalls: t.totalCalls,
      completedCount: t.completedCount,
      failedCount: t.failedCount,
      successRate: t.totalCalls > 0 ? Math.round((t.completedCount / t.totalCalls) * 100) : 0,
      avgDurationMs: t.durationCount > 0 ? Math.round(t.totalDurationMs / t.durationCount) : 0,
    }));

    return { totalCalls: calls.length, tools };
  }

  /**
   * Retrieves workspace-wide live agent operations, tasks, events, and MCP tool call telemetry
   */
  static async getActivityTelemetry(workspaceId, userId) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;
    const runWhere = { project: { workspaceId: targetWorkspaceId } };
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const activeStatuses = [
      "QUEUED",
      "PLANNING",
      "RUNNING",
      "VERIFYING",
      "SYNTHESIZING",
      "WAITING_FOR_APPROVAL",
      "REQUIRES_INPUT",
    ];

    // Sequential queries for Neon PgBouncer stability
    const totalRuns = await prisma.researchRun.count({ where: runWhere });
    const activeRunsCount = await prisma.researchRun.count({
      where: { ...runWhere, status: { in: activeStatuses } },
    });
    const completedRunsCount = await prisma.researchRun.count({
      where: { ...runWhere, status: "COMPLETED" },
    });
    const failedRunsCount = await prisma.researchRun.count({
      where: { ...runWhere, status: "FAILED" },
    });

    const totalEvents = await prisma.researchEvent.count({
      where: { run: runWhere },
    });
    const eventsLast24h = await prisma.researchEvent.count({
      where: { run: runWhere, createdAt: { gte: since24h } },
    });

    const totalTasks = await prisma.researchTask.count({
      where: { run: runWhere },
    });
    const completedTasks = await prisma.researchTask.count({
      where: { run: runWhere, status: "COMPLETED" },
    });
    const runningTasks = await prisma.researchTask.count({
      where: { run: runWhere, status: "RUNNING" },
    });

    const completedWithTimestamps = await prisma.researchRun.findMany({
      where: {
        ...runWhere,
        status: "COMPLETED",
        startedAt: { not: null },
        completedAt: { not: null },
      },
      select: { startedAt: true, completedAt: true },
      take: 100,
      orderBy: { completedAt: "desc" },
    });

    const durations = completedWithTimestamps
      .map((r) => r.completedAt.getTime() - r.startedAt.getTime())
      .filter((ms) => ms >= 0);
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;

    const recentRuns = await prisma.researchRun.findMany({
      where: runWhere,
      orderBy: { createdAt: "desc" },
      take: 15,
      select: {
        id: true,
        question: true,
        status: true,
        configuration: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true,
        errorMessage: true,
        project: { select: { id: true, title: true } },
        _count: {
          select: {
            events: true,
            tasks: true,
            runSources: true,
            claims: true,
          },
        },
      },
    });

    const runIds = recentRuns.map((r) => r.id);

    const recentTasks =
      runIds.length > 0
        ? await prisma.researchTask.findMany({
            where: { runId: { in: runIds } },
            orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
            select: {
              id: true,
              runId: true,
              title: true,
              description: true,
              assignedAgent: true,
              status: true,
              priority: true,
              startedAt: true,
              completedAt: true,
              createdAt: true,
              updatedAt: true,
            },
          })
        : [];

    const recentEvents =
      runIds.length > 0
        ? await prisma.researchEvent.findMany({
            where: { runId: { in: runIds } },
            orderBy: [{ createdAt: "desc" }, { sequence: "desc" }],
            take: 180,
            select: {
              id: true,
              runId: true,
              sequence: true,
              eventType: true,
              severity: true,
              agentName: true,
              message: true,
              payload: true,
              createdAt: true,
            },
          })
        : [];

    const recentToolCalls =
      runIds.length > 0
        ? await prisma.mCPToolCall.findMany({
            where: { runId: { in: runIds } },
            orderBy: { createdAt: "desc" },
            take: 60,
            select: {
              id: true,
              runId: true,
              toolName: true,
              status: true,
              durationMs: true,
              createdAt: true,
              server: { select: { name: true } },
            },
          })
        : [];

    const tasksByRun = {};
    for (const t of recentTasks) {
      if (!tasksByRun[t.runId]) tasksByRun[t.runId] = [];
      tasksByRun[t.runId].push(t);
    }

    const eventsByRun = {};
    for (const ev of recentEvents) {
      if (!eventsByRun[ev.runId]) eventsByRun[ev.runId] = [];
      if (eventsByRun[ev.runId].length < 25) {
        eventsByRun[ev.runId].push(ev);
      }
    }

    const toolCallsByRun = {};
    for (const tc of recentToolCalls) {
      if (!toolCallsByRun[tc.runId]) toolCallsByRun[tc.runId] = [];
      toolCallsByRun[tc.runId].push({
        id: tc.id,
        toolName: tc.toolName,
        serverName: tc.server?.name || "MCP",
        status: tc.status,
        durationMs: tc.durationMs,
        createdAt: tc.createdAt,
      });
    }

    const wsSettings =
      ws.settings && typeof ws.settings === "object" ? ws.settings : {};
    const workspaceModels = wsSettings.modelRouting || null;

    const runs = recentRuns.map((run) => {
      const cfg =
        run.configuration && typeof run.configuration === "object"
          ? run.configuration
          : {};
      const runTasks = tasksByRun[run.id] || [];
      const runEvents = eventsByRun[run.id] || [];
      const runToolCalls = toolCallsByRun[run.id] || [];

      const activeTask =
        runTasks.find((t) => t.status === "RUNNING") ||
        runTasks.find((t) => t.status === "FAILED") ||
        [...runTasks].reverse().find((t) => t.status === "COMPLETED") ||
        runTasks[0] ||
        null;

      const latestEvent = runEvents[0] || null;
      const startMs = run.startedAt
        ? new Date(run.startedAt).getTime()
        : new Date(run.createdAt).getTime();
      const endMs = run.completedAt
        ? new Date(run.completedAt).getTime()
        : activeStatuses.includes(run.status)
        ? Date.now()
        : new Date(run.updatedAt).getTime();

      return {
        id: run.id,
        question: run.question,
        status: run.status,
        project:
          run.project?.title === UNASSIGNED_PROJECT_TITLE
            ? { ...run.project, title: "Unassigned", isUnassigned: true }
            : run.project,
        depth: cfg.depth || cfg.researchDepth || "standard",
        modelRouting: cfg.modelRouting || workspaceModels,
        durationMs: Math.max(0, endMs - startMs),
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        errorMessage: run.errorMessage,
        counts: {
          events: run._count?.events || 0,
          tasks: run._count?.tasks || 0,
          sources: run._count?.runSources || 0,
          claims: run._count?.claims || 0,
        },
        activeAgentName:
          latestEvent?.agentName ||
          activeTask?.assignedAgent ||
          "Lead Orchestrator",
        activeTaskTitle:
          activeTask?.title || latestEvent?.message || "Initializing pipeline",
        latestMessage: latestEvent?.message || run.errorMessage || null,
        tasks: runTasks,
        events: runEvents,
        toolCalls: runToolCalls,
      };
    });

    const taskSuccessRate =
      totalTasks > 0
        ? Math.round((completedTasks / totalTasks) * 1000) / 10
        : totalRuns > 0
        ? Math.round((completedRunsCount / totalRuns) * 1000) / 10
        : 0;

    return {
      summary: {
        totalExecutions: totalEvents,
        executionsLast24h: eventsLast24h,
        totalRuns,
        activeRuns: activeRunsCount,
        completedRuns: completedRunsCount,
        failedRuns: failedRunsCount,
        totalTasks,
        completedTasks,
        runningTasks,
        taskSuccessRate,
        avgDurationMs,
      },
      workspaceModels,
      runs,
    };
  }
}
