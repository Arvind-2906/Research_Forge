import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { logger } from "../utils/logger.js";
import { WorkspaceService } from "./workspaceService.js";
import { UNASSIGNED_PROJECT_TITLE } from "./projectService.js";
import { assertDestructiveWorkspacePermission, assertWriteWorkspacePermission } from "../utils/rbac.js";

export class KnowledgeGraphService {
  /**
   * Helper to ensure user has access to workspace
   */
  static async validateWorkspaceAccess(workspaceId, userId) {
    let ws = null;
    if (workspaceId && workspaceId !== "ws_default_01") {
      ws = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: { members: { where: { userId } } },
      });
      if (!ws) {
        throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
      }
    } else {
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
   * Creates a knowledge node with semantic embedding
   */
  static async createNode(userId, data) {
    const workspace = await this.validateWorkspaceAccess(data.workspaceId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "knowledge node" });

    try {
      const response = await AIEngineClient.post("/api/v1/kg/nodes", {
        workspace_id: workspace.id,
        name: data.name,
        type: data.type || "CONCEPT",
        description: data.description,
        metadata: data.metadata,
        deduplicate: data.deduplicate ?? true,
      });
      if (response?.data) {
        return response.data;
      }
    } catch (err) {
      logger.warn(`[KnowledgeGraphService] AI Engine createNode fallback: ${err.message}`);
    }

    // Direct fallback to Prisma
    return prisma.knowledgeNode.create({
      data: {
        workspaceId: workspace.id,
        name: data.name,
        type: data.type || "CONCEPT",
        description: data.description,
        metadata: data.metadata,
      },
    });
  }

  /**
   * Lists nodes in a workspace
   */
  static async listNodes(userId, workspaceId, query) {
    const ws = await this.validateWorkspaceAccess(workspaceId, userId);
    const targetWorkspaceId = ws.id;

    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    const where = {
      workspaceId: targetWorkspaceId,
      ...(query.type ? { type: query.type } : {}),
      ...(query.search
        ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { description: { contains: query.search, mode: "insensitive" } },
          ],
        }
        : {}),
    };

    const total = await prisma.knowledgeNode.count({ where });
    const nodes = await prisma.knowledgeNode.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        _count: {
          select: { outgoingEdges: true, incomingEdges: true },
        },
      },
    });

    return formatPaginatedResponse(nodes, total, page, limit);
  }

  /**
   * Retrieves single node by ID
   */
  static async getNodeById(userId, nodeId) {
    const node = await prisma.knowledgeNode.findUnique({
      where: { id: nodeId },
      include: {
        outgoingEdges: {
          include: { targetNode: { select: { id: true, name: true, type: true } } },
        },
        incomingEdges: {
          include: { sourceNode: { select: { id: true, name: true, type: true } } },
        },
      },
    });

    if (!node) {
      throw new AppError("Knowledge node not found", 404, "NODE_NOT_FOUND");
    }

    await this.validateWorkspaceAccess(node.workspaceId, userId);
    return node;
  }

  /**
   * Updates an existing node
   */
  static async updateNode(userId, nodeId, data) {
    const node = await this.getNodeById(userId, nodeId);
    const workspace = await this.validateWorkspaceAccess(node.workspaceId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "knowledge node" });

    return prisma.knowledgeNode.update({
      where: { id: nodeId },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.type ? { type: data.type } : {}),
        ...(data.metadata ? { metadata: data.metadata } : {}),
      },
    });
  }

  /**
   * Deletes a node (OWNER or ADMIN only, or creator if recorded in metadata; VIEWER denied)
   */
  static async deleteNode(userId, nodeId) {
    const node = await this.getNodeById(userId, nodeId);
    const workspace = await this.validateWorkspaceAccess(node.workspaceId, userId);
    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      creatorId: node.metadata?.createdById || null,
      allowCreator: true,
      resourceLabel: "knowledge node",
    });

    await prisma.knowledgeNode.delete({
      where: { id: nodeId },
    });

    return { success: true, message: "Node deleted successfully" };
  }

  /**
   * Creates or updates a relationship edge between two nodes
   */
  static async createEdge(userId, data) {
    const sourceNode = await prisma.knowledgeNode.findUnique({
      where: { id: data.sourceNodeId },
    });
    const targetNode = await prisma.knowledgeNode.findUnique({
      where: { id: data.targetNodeId },
    });

    if (!sourceNode || !targetNode) {
      throw new AppError("Source or target node not found", 404, "NODE_NOT_FOUND");
    }

    if (sourceNode.workspaceId !== targetNode.workspaceId) {
      throw new AppError(
        "Cannot link nodes across different workspaces",
        400,
        "CROSS_WORKSPACE_EDGE_FORBIDDEN"
      );
    }

    const workspace = await this.validateWorkspaceAccess(sourceNode.workspaceId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "knowledge edge" });

    return prisma.knowledgeEdge.upsert({
      where: {
        sourceNodeId_targetNodeId_relationship: {
          sourceNodeId: data.sourceNodeId,
          targetNodeId: data.targetNodeId,
          relationship: data.relationship,
        },
      },
      update: {
        description: data.description,
        weight: data.weight ?? 1.0,
        metadata: data.metadata,
      },
      create: {
        sourceNodeId: data.sourceNodeId,
        targetNodeId: data.targetNodeId,
        relationship: data.relationship,
        description: data.description,
        weight: data.weight ?? 1.0,
        metadata: data.metadata,
      },
      include: {
        sourceNode: { select: { id: true, name: true, type: true } },
        targetNode: { select: { id: true, name: true, type: true } },
      },
    });
  }

  /**
   * Deletes an edge (OWNER or ADMIN only, or creator if recorded in metadata; VIEWER denied)
   */
  static async deleteEdge(userId, edgeId) {
    const edge = await prisma.knowledgeEdge.findUnique({
      where: { id: edgeId },
      include: { sourceNode: true },
    });

    if (!edge) {
      throw new AppError("Edge not found", 404, "EDGE_NOT_FOUND");
    }

    const workspace = await this.validateWorkspaceAccess(edge.sourceNode.workspaceId, userId);
    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      creatorId: edge.metadata?.createdById || null,
      allowCreator: true,
      resourceLabel: "knowledge edge",
    });

    await prisma.knowledgeEdge.delete({
      where: { id: edgeId },
    });

    return { success: true, message: "Edge deleted successfully" };
  }

  /**
   * Retrieves local graph neighborhood (depth 1 or 2)
   */
  static async getNeighborhood(userId, nodeId, depth = 1) {
    const centerNode = await this.getNodeById(userId, nodeId);

    const edges = await prisma.knowledgeEdge.findMany({
      where: {
        OR: [{ sourceNodeId: nodeId }, { targetNodeId: nodeId }],
      },
      include: {
        sourceNode: { select: { id: true, name: true, type: true, description: true } },
        targetNode: { select: { id: true, name: true, type: true, description: true } },
      },
    });

    const nodeMap = new Map();
    nodeMap.set(centerNode.id, {
      id: centerNode.id,
      name: centerNode.name,
      type: centerNode.type,
      description: centerNode.description,
    });

    for (const e of edges) {
      nodeMap.set(e.sourceNode.id, e.sourceNode);
      nodeMap.set(e.targetNode.id, e.targetNode);
    }

    return {
      center: centerNode,
      nodes: Array.from(nodeMap.values()),
      edges,
    };
  }

  /**
   * Resolves all KnowledgeNode IDs associated with a specific research run
   */
  static async getRunScopedNodeSet(userId, runId) {
    const run = await prisma.researchRun.findUnique({
      where: { id: runId },
      include: {
        project: {
          include: {
            workspace: {
              include: { members: { where: { userId } } },
            },
          },
        },
      },
    });

    if (!run) {
      throw new AppError("Research run not found", 404, "RUN_NOT_FOUND");
    }

    const ws = run.project.workspace;
    const isOwner = ws.ownerId === userId;
    const isMember = ws.members?.length > 0;
    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    const [runSources, runDocs, runClaims, allWsNodes] = await Promise.all([
      prisma.researchRunSource.findMany({
        where: { runId: run.id },
        select: { sourceId: true },
      }),
      prisma.documentAsset.findMany({
        where: { runId: run.id },
        select: { id: true, metadata: true },
      }),
      prisma.researchClaim.findMany({
        where: { runId: run.id },
        select: { id: true },
      }),
      prisma.knowledgeNode.findMany({
        where: { workspaceId: ws.id },
        orderBy: { createdAt: "desc" },
        take: 400,
        include: {
          _count: {
            select: { outgoingEdges: true, incomingEdges: true },
          },
        },
      }),
    ]);

    const sourceIdSet = new Set(runSources.map((s) => s.sourceId));
    const docIdSet = new Set(runDocs.map((d) => d.id));
    for (const d of runDocs) {
      if (d.metadata && typeof d.metadata === "object" && d.metadata.sourceId) {
        sourceIdSet.add(d.metadata.sourceId);
      }
    }
    const claimIdSet = new Set(runClaims.map((c) => c.id));
    const topicTitle = (run.question || "").slice(0, 120).toLowerCase();

    const matchedNodeIds = new Set();
    let hasTopicOrClaim = false;

    for (const node of allWsNodes) {
      const meta = node.metadata && typeof node.metadata === "object" ? node.metadata : {};
      const matchMetaRun =
        meta.runId === run.id || (Array.isArray(meta.runIds) && meta.runIds.includes(run.id));
      const matchSource = meta.sourceId && sourceIdSet.has(meta.sourceId);
      const matchDoc = meta.documentId && docIdSet.has(meta.documentId);
      const matchClaim = meta.claimId && claimIdSet.has(meta.claimId);
      const matchTopic =
        node.type === "TOPIC" && topicTitle && (node.name || "").toLowerCase() === topicTitle;

      if (matchMetaRun || matchSource || matchDoc || matchClaim || matchTopic) {
        matchedNodeIds.add(node.id);
        if (node.type === "TOPIC" || node.type === "CLAIM") {
          hasTopicOrClaim = true;
        }
      }
    }

    return { run, workspace: ws, allWsNodes, matchedNodeIds, hasTopicOrClaim };
  }

  /**
   * Resolves nodes belonging to a single real ResearchProject (its runs + attached documents)
   */
  static async getProjectScopedNodeSet(userId, projectId) {
    const project = await prisma.researchProject.findUnique({
      where: { id: projectId },
      include: {
        workspace: {
          include: { members: { where: { userId } } },
        },
      },
    });

    if (!project || project.title === UNASSIGNED_PROJECT_TITLE) {
      throw new AppError("Research project not found", 404, "PROJECT_NOT_FOUND");
    }

    const ws = project.workspace;
    const isOwner = ws.ownerId === userId;
    const isMember = ws.members?.length > 0;
    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    const projectRuns = await prisma.researchRun.findMany({
      where: { projectId: project.id },
      select: { id: true, question: true, status: true },
    });
    const runIds = projectRuns.map((r) => r.id);
    const runIdSet = new Set(runIds);
    const topicTitleSet = new Set(
      projectRuns
        .map((r) => (r.question || "").slice(0, 120).toLowerCase())
        .filter(Boolean)
    );

    const runSources =
      runIds.length > 0
        ? await prisma.researchRunSource.findMany({
          where: { runId: { in: runIds } },
          select: { sourceId: true },
        })
        : [];

    const projectDocs = await prisma.documentAsset.findMany({
      where: {
        OR: [
          { projectId: project.id },
          ...(runIds.length > 0 ? [{ runId: { in: runIds } }] : []),
        ],
      },
      select: { id: true, metadata: true },
    });

    const runClaims =
      runIds.length > 0
        ? await prisma.researchClaim.findMany({
          where: { runId: { in: runIds } },
          select: { id: true },
        })
        : [];

    const allWsNodes = await prisma.knowledgeNode.findMany({
      where: { workspaceId: ws.id },
      orderBy: { createdAt: "desc" },
      take: 500,
      include: {
        _count: {
          select: { outgoingEdges: true, incomingEdges: true },
        },
      },
    });

    const sourceIdSet = new Set(runSources.map((s) => s.sourceId));
    const docIdSet = new Set(projectDocs.map((d) => d.id));
    for (const d of projectDocs) {
      if (d.metadata && typeof d.metadata === "object" && d.metadata.sourceId) {
        sourceIdSet.add(d.metadata.sourceId);
      }
    }
    const claimIdSet = new Set(runClaims.map((c) => c.id));

    const matchedNodeIds = new Set();
    const populatedRunIds = new Set();

    for (const node of allWsNodes) {
      const meta = node.metadata && typeof node.metadata === "object" ? node.metadata : {};
      const matchMetaProject = meta.projectId === project.id;
      const metaRunMatchId =
        meta.runId && runIdSet.has(meta.runId)
          ? meta.runId
          : Array.isArray(meta.runIds)
            ? meta.runIds.find((rid) => runIdSet.has(rid))
            : null;
      const matchSource = meta.sourceId && sourceIdSet.has(meta.sourceId);
      const matchDoc = meta.documentId && docIdSet.has(meta.documentId);
      const matchClaim = meta.claimId && claimIdSet.has(meta.claimId);
      const matchTopic =
        node.type === "TOPIC" && topicTitleSet.has((node.name || "").toLowerCase());

      if (
        matchMetaProject ||
        metaRunMatchId ||
        matchSource ||
        matchDoc ||
        matchClaim ||
        matchTopic
      ) {
        matchedNodeIds.add(node.id);
        if (metaRunMatchId && (node.type === "TOPIC" || node.type === "CLAIM")) {
          populatedRunIds.add(metaRunMatchId);
        } else if (matchTopic) {
          const matchingRun = projectRuns.find(
            (r) => (r.question || "").slice(0, 120).toLowerCase() === (node.name || "").toLowerCase()
          );
          if (matchingRun) populatedRunIds.add(matchingRun.id);
        }
      }
    }

    const unpopulatedCompletedRunIds = projectRuns
      .filter((r) => r.status === "COMPLETED" && !populatedRunIds.has(r.id))
      .map((r) => r.id);

    return {
      project,
      workspace: ws,
      projectRuns,
      allWsNodes,
      matchedNodeIds,
      unpopulatedCompletedRunIds,
    };
  }

  /**
   * Executes hybrid vector and keyword search across graph nodes
   */
  static async searchGraph(userId, data) {
    let targetWorkspaceId = null;
    let allowedNodeIds = null;

    if (data.runId) {
      const scoped = await this.getRunScopedNodeSet(userId, data.runId);
      targetWorkspaceId = scoped.workspace.id;
      allowedNodeIds = scoped.matchedNodeIds;
    } else if (data.projectId) {
      const scoped = await this.getProjectScopedNodeSet(userId, data.projectId);
      targetWorkspaceId = scoped.workspace.id;
      allowedNodeIds = scoped.matchedNodeIds;
    } else {
      const ws = await this.validateWorkspaceAccess(data.workspaceId, userId);
      targetWorkspaceId = ws.id;
    }

    try {
      const response = await AIEngineClient.post("/api/v1/kg/search", {
        workspace_id: targetWorkspaceId,
        query: data.query,
        node_type: data.nodeType,
        limit: data.runId || data.projectId ? 60 : data.limit || 20,
        min_similarity: data.minSimilarity || 0.3,
      });

      if (Array.isArray(response?.data)) {
        const filtered = allowedNodeIds
          ? response.data.filter((n) => allowedNodeIds.has(n.id))
          : response.data;
        return filtered.slice(0, data.limit || 20);
      }
    } catch (err) {
      logger.warn(`[KnowledgeGraphService] AI Engine searchGraph fallback: ${err.message}`);
    }

    // Direct fallback to Prisma keyword search
    const fallback = await prisma.knowledgeNode.findMany({
      where: {
        workspaceId: targetWorkspaceId,
        ...(allowedNodeIds ? { id: { in: Array.from(allowedNodeIds) } } : {}),
        ...(data.nodeType ? { type: data.nodeType } : {}),
        OR: [
          { name: { contains: data.query, mode: "insensitive" } },
          { description: { contains: data.query, mode: "insensitive" } },
        ],
      },
      take: data.limit || 20,
    });
    return fallback;
  }

  /**
   * Auto-populates knowledge graph from a research run
   */
  static async populateFromRun(userId, runId) {
    const run = await prisma.researchRun.findUnique({
      where: { id: runId },
      include: { project: true },
    });

    if (!run) {
      throw new AppError("Research run not found", 404, "RUN_NOT_FOUND");
    }

    const workspace = await this.validateWorkspaceAccess(run.project.workspaceId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "knowledge graph" });

    try {
      const response = await AIEngineClient.post(`/api/v1/kg/populate-from-run/${runId}`, {
        workspace_id: run.project.workspaceId,
      });
      return response.data || response;
    } catch (err) {
      logger.warn(`[KnowledgeGraphService] AI Engine populateFromRun fallback (${err.message})`);
      return this.populateFromRunPrismaFallback(run);
    }
  }

  /**
   * Direct PostgreSQL fallback to populate Knowledge Graph nodes & edges when AI Engine is offline
   */
  static async populateFromRunPrismaFallback(run) {
    const workspaceId = run.project.workspaceId;
    const topicName = (run.question || "Research Topic").slice(0, 120);

    let topicNode = await prisma.knowledgeNode.findFirst({
      where: { workspaceId, type: "TOPIC", name: { equals: topicName, mode: "insensitive" } },
    });
    if (!topicNode) {
      topicNode = await prisma.knowledgeNode.create({
        data: {
          workspaceId,
          name: topicName,
          type: "TOPIC",
          description: run.question,
          metadata: { runId: run.id, projectId: run.projectId },
        },
      });
    }

    const [runSources, claims] = await Promise.all([
      prisma.researchRunSource.findMany({
        where: { runId: run.id },
        include: { source: true },
      }),
      prisma.researchClaim.findMany({
        where: { runId: run.id },
        include: {
          evidences: {
            include: {
              evidence: {
                include: {
                  snapshot: { include: { source: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    const sourceList = [];
    const seenSourceIds = new Set();
    for (const rs of runSources) {
      if (rs.source && !seenSourceIds.has(rs.source.id)) {
        seenSourceIds.add(rs.source.id);
        sourceList.push(rs.source);
      }
    }
    for (const c of claims) {
      for (const ce of c.evidences || []) {
        const src = ce.evidence?.snapshot?.source;
        if (src && !seenSourceIds.has(src.id)) {
          seenSourceIds.add(src.id);
          sourceList.push(src);
        }
      }
    }

    let nodesCount = 1;
    let edgesCount = 0;
    const sourceNodeMap = new Map();

    for (const src of sourceList) {
      const srcName = (src.title || src.url || "External Source").slice(0, 120);
      let srcNode = await prisma.knowledgeNode.findFirst({
        where: { workspaceId, type: "SOURCE", name: { equals: srcName, mode: "insensitive" } },
      });
      if (!srcNode) {
        srcNode = await prisma.knowledgeNode.create({
          data: {
            workspaceId,
            name: srcName,
            type: "SOURCE",
            description: `Source URL: ${src.url || "N/A"}`,
            metadata: { sourceId: src.id, url: src.url, domain: src.domain, runId: run.id },
          },
        });
        nodesCount += 1;
      }
      sourceNodeMap.set(src.id, srcNode.id);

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
          description: "Source referenced during research run",
        },
      });
      edgesCount += 1;
    }

    for (const c of claims) {
      const claimName = (c.claim || "").slice(0, 120);
      if (!claimName) continue;
      let claimNode = await prisma.knowledgeNode.findFirst({
        where: { workspaceId, type: "CLAIM", name: { equals: claimName, mode: "insensitive" } },
      });
      if (!claimNode) {
        claimNode = await prisma.knowledgeNode.create({
          data: {
            workspaceId,
            name: claimName,
            type: "CLAIM",
            description: c.claim,
            metadata: { claimId: c.id, status: c.status, confidence: c.confidence, runId: run.id },
          },
        });
        nodesCount += 1;
      }

      await prisma.knowledgeEdge.upsert({
        where: {
          sourceNodeId_targetNodeId_relationship: {
            sourceNodeId: claimNode.id,
            targetNodeId: topicNode.id,
            relationship: "PART_OF",
          },
        },
        update: {},
        create: {
          sourceNodeId: claimNode.id,
          targetNodeId: topicNode.id,
          relationship: "PART_OF",
          description: "Finding discovered under this research topic",
        },
      });
      edgesCount += 1;

      const rel = c.status === "CONTRADICTED" ? "CONTRADICTS" : "SUPPORTS";
      for (const ce of c.evidences || []) {
        const srcId = ce.evidence?.snapshot?.source?.id;
        const srcNodeId = srcId ? sourceNodeMap.get(srcId) : null;
        if (srcNodeId) {
          await prisma.knowledgeEdge.upsert({
            where: {
              sourceNodeId_targetNodeId_relationship: {
                sourceNodeId: srcNodeId,
                targetNodeId: claimNode.id,
                relationship: rel,
              },
            },
            update: {},
            create: {
              sourceNodeId: srcNodeId,
              targetNodeId: claimNode.id,
              relationship: rel,
              description: ce.evidence?.supportingQuote || "Verified evidence link",
              weight: ce.confidence ?? c.confidence ?? 1.0,
            },
          });
          edgesCount += 1;
        }
      }
    }

    return { success: true, run_id: run.id, topic_node_id: topicNode.id, nodes_count: nodesCount, edges_count: edgesCount };
  }

  static async fetchConnectingEdges(nodeIds) {
    if (!nodeIds || nodeIds.length === 0) return [];
    return prisma.knowledgeEdge.findMany({
      where: {
        sourceNodeId: { in: nodeIds },
        targetNodeId: { in: nodeIds },
      },
      include: {
        sourceNode: { select: { id: true, name: true, type: true } },
        targetNode: { select: { id: true, name: true, type: true } },
      },
      take: 300,
    });
  }

  /**
   * Returns a workspace or run-scoped subgraph (nodes + connecting edges) for interactive visualization
   */
  static async getWorkspaceGraph(userId, workspaceId, query = {}) {
    const limit = Math.min(120, Math.max(10, parseInt(query.limit || "80", 10) || 80));

    if (query.runId) {
      let scoped = await this.getRunScopedNodeSet(userId, query.runId);
      if (scoped.run.status === "COMPLETED" && !scoped.hasTopicOrClaim) {
        try {
          await this.populateFromRun(userId, query.runId);
          scoped = await this.getRunScopedNodeSet(userId, query.runId);
        } catch (err) {
          logger.warn(`[KnowledgeGraphService] Auto-populate for run ${query.runId} skipped: ${err.message}`);
        }
      }

      const typeFilter =
        query.type && query.type !== "all" ? query.type.toUpperCase() : null;
      const searchFilter = query.search ? query.search.trim().toLowerCase() : null;

      const nodes = scoped.allWsNodes
        .filter((n) => {
          if (!scoped.matchedNodeIds.has(n.id)) return false;
          if (typeFilter && n.type !== typeFilter) return false;
          if (searchFilter) {
            const nameMatch = (n.name || "").toLowerCase().includes(searchFilter);
            const descMatch = (n.description || "").toLowerCase().includes(searchFilter);
            if (!nameMatch && !descMatch) return false;
          }
          return true;
        })
        .slice(0, limit);

      const edges = await this.fetchConnectingEdges(nodes.map((n) => n.id));
      return { workspaceId: scoped.workspace.id, runId: query.runId, nodes, edges };
    }

    if (query.projectId) {
      let scoped = await this.getProjectScopedNodeSet(userId, query.projectId);
      if (scoped.unpopulatedCompletedRunIds.length > 0) {
        for (const rId of scoped.unpopulatedCompletedRunIds.slice(0, 6)) {
          try {
            await this.populateFromRun(userId, rId);
          } catch (err) {
            logger.warn(`[KnowledgeGraphService] Auto-populate for project run ${rId} skipped: ${err.message}`);
          }
        }
        scoped = await this.getProjectScopedNodeSet(userId, query.projectId);
      }

      const typeFilter =
        query.type && query.type !== "all" ? query.type.toUpperCase() : null;
      const searchFilter = query.search ? query.search.trim().toLowerCase() : null;

      const filtered = scoped.allWsNodes.filter((n) => {
        if (!scoped.matchedNodeIds.has(n.id)) return false;
        if (typeFilter && n.type !== typeFilter) return false;
        if (searchFilter) {
          const nameMatch = (n.name || "").toLowerCase().includes(searchFilter);
          const descMatch = (n.description || "").toLowerCase().includes(searchFilter);
          if (!nameMatch && !descMatch) return false;
        }
        return true;
      });

      const topics = filtered.filter((n) => n.type === "TOPIC");
      const sources = filtered.filter((n) => n.type === "SOURCE");
      const others = filtered.filter((n) => n.type !== "TOPIC" && n.type !== "SOURCE");
      const nodes = [...topics, ...sources, ...others].slice(0, limit);

      const edges = await this.fetchConnectingEdges(nodes.map((n) => n.id));
      return { workspaceId: scoped.workspace.id, projectId: query.projectId, nodes, edges };
    }

    const ws = await this.validateWorkspaceAccess(workspaceId, userId);

    const where = {
      workspaceId: ws.id,
      ...(query.type && query.type !== "all" ? { type: query.type.toUpperCase() } : {}),
      ...(query.search
        ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { description: { contains: query.search, mode: "insensitive" } },
          ],
        }
        : {}),
    };

    const allNodes = await prisma.knowledgeNode.findMany({
      where,
      take: Math.max(limit * 2, 120),
      orderBy: { createdAt: "desc" },
      include: {
        _count: {
          select: { outgoingEdges: true, incomingEdges: true },
        },
      },
    });

    // Prioritize TOPIC hubs and SOURCE nodes so graph edges remain connected cleanly
    const topics = allNodes.filter((n) => n.type === "TOPIC");
    const sources = allNodes.filter((n) => n.type === "SOURCE");
    const others = allNodes.filter((n) => n.type !== "TOPIC" && n.type !== "SOURCE");
    const nodes = [...topics, ...sources, ...others].slice(0, limit);

    const edges = await this.fetchConnectingEdges(nodes.map((n) => n.id));
    return { workspaceId: ws.id, nodes, edges };
  }

  /**
   * Automatically links a SOURCE node to semantically or lexically related TOPIC / CLAIM / CONCEPT nodes
   */
  static async linkSourceNodeToRelatedNodes(workspaceId, sourceNode, extraQueryText = "") {
    if (!workspaceId || !sourceNode?.id) return 0;

    const cleanName = (sourceNode.name || "")
      .replace(/\.[a-z0-9]{1,5}$/i, "")
      .replace(/[_-]+/g, " ")
      .trim();
    const searchQuery = [cleanName, extraQueryText].filter(Boolean).join(" ").slice(0, 240);
    if (!searchQuery) return 0;

    const candidates = new Map();

    // 1. Try semantic vector search via AI Engine
    try {
      const resp = await AIEngineClient.post("/api/v1/kg/search", {
        workspace_id: workspaceId,
        query: searchQuery,
        limit: 10,
        min_similarity: 0.30,
      });
      for (const item of resp?.data || []) {
        if (item?.id && item.id !== sourceNode.id && item.type !== "SOURCE") {
          candidates.set(item.id, item);
        }
      }
    } catch {
      // Fall through to keyword matching below
    }

    // 2. Supplement with Prisma keyword matching on significant tokens (len >= 4)
    const tokens = Array.from(
      new Set(
        searchQuery
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 4 && !["document", "brief", "research", "report", "file", "notes"].includes(t))
      )
    ).slice(0, 5);

    if (tokens.length > 0) {
      const kwMatches = await prisma.knowledgeNode.findMany({
        where: {
          workspaceId,
          id: { not: sourceNode.id },
          type: { in: ["TOPIC", "CONCEPT", "ENTITY", "CLAIM"] },
          OR: tokens.flatMap((t) => [
            { name: { contains: t, mode: "insensitive" } },
            { description: { contains: t, mode: "insensitive" } },
          ]),
        },
        take: 10,
      });
      for (const m of kwMatches) {
        if (!candidates.has(m.id)) {
          candidates.set(m.id, m);
        }
      }
    }

    let createdEdges = 0;
    let topicLinks = 0;
    let relatedLinks = 0;

    for (const target of candidates.values()) {
      if (target.type === "TOPIC" && topicLinks < 3) {
        await prisma.knowledgeEdge.upsert({
          where: {
            sourceNodeId_targetNodeId_relationship: {
              sourceNodeId: target.id,
              targetNodeId: sourceNode.id,
              relationship: "REFERENCES",
            },
          },
          update: {},
          create: {
            sourceNodeId: target.id,
            targetNodeId: sourceNode.id,
            relationship: "REFERENCES",
            description: "Workspace document matched to research topic",
          },
        });
        topicLinks += 1;
        createdEdges += 1;
      } else if (target.type !== "TOPIC" && relatedLinks < 4) {
        await prisma.knowledgeEdge.upsert({
          where: {
            sourceNodeId_targetNodeId_relationship: {
              sourceNodeId: sourceNode.id,
              targetNodeId: target.id,
              relationship: "RELATED_TO",
            },
          },
          update: {},
          create: {
            sourceNodeId: sourceNode.id,
            targetNodeId: target.id,
            relationship: "RELATED_TO",
            description: "Uploaded document semantically linked to workspace knowledge",
          },
        });
        relatedLinks += 1;
        createdEdges += 1;
      }
    }

    return createdEdges;
  }

  /**
   * Syncs completed runs in a workspace (or scoped to a project) into the Knowledge Graph
   */
  static async syncCompletedRuns(userId, workspaceId, projectId = null) {
    let targetWorkspaceId = null;

    if (projectId) {
      const scoped = await this.getProjectScopedNodeSet(userId, projectId);
      assertWriteWorkspacePermission({
        workspace: scoped.workspace,
        userId,
        resourceLabel: "knowledge graph",
      });
      targetWorkspaceId = scoped.workspace.id;
    } else {
      const ws = await this.validateWorkspaceAccess(workspaceId, userId);
      assertWriteWorkspacePermission({
        workspace: ws,
        userId,
        resourceLabel: "knowledge graph",
      });
      targetWorkspaceId = ws.id;
    }

    const completedRuns = await prisma.researchRun.findMany({
      where: {
        status: "COMPLETED",
        ...(projectId ? { projectId } : { project: { workspaceId: targetWorkspaceId } }),
      },
      include: { project: true },
      orderBy: { createdAt: "desc" },
      take: 15,
    });

    let syncedRuns = 0;
    let totalNodes = 0;
    let totalEdges = 0;

    for (const run of completedRuns) {
      try {
        const res = await this.populateFromRun(userId, run.id);
        syncedRuns += 1;
        totalNodes += res?.nodes_count || 0;
        totalEdges += res?.edges_count || 0;
      } catch (err) {
        logger.warn(`[KnowledgeGraphService] Sync run ${run.id} skipped: ${err.message}`);
      }
    }

          if (!projectId) {
            // Also link any standalone uploaded SOURCE nodes in this workspace to matching TOPIC/CLAIM nodes
            try {
              const standaloneSources = await prisma.knowledgeNode.findMany({
                where: {
                  workspaceId: targetWorkspaceId,
                  type: "SOURCE",
                },
                include: {
                  _count: { select: { outgoingEdges: true, incomingEdges: true } },
                },
                take: 30,
              });
              for (const sNode of standaloneSources) {
                if ((sNode._count?.outgoingEdges || 0) === 0 && (sNode._count?.incomingEdges || 0) === 0) {
                  totalEdges += await this.linkSourceNodeToRelatedNodes(targetWorkspaceId, sNode);
                }
              }
            } catch (linkErr) {
              logger.warn(`[KnowledgeGraphService] Standalone source auto-link notice: ${linkErr.message}`);
            }
          }

          return { syncedRuns, totalNodes, totalEdges };
        }
      }
