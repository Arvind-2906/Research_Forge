import { prisma } from "./prisma.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { WorkspaceService } from "./workspaceService.js";
import { ResearchService } from "./researchService.js";
import { AppError } from "../middleware/errorHandler.js";
import { logger } from "../utils/logger.js";

const DEFAULT_MCP_SERVERS = [
  {
    id: "tavily",
    name: "Tavily Search MCP",
    code: "TV",
    status: "connected",
    description: "Real-time epistemological web search, factual verification, and deep research extraction.",
    latency: "14ms",
    transportUri: "mcp+https://gateway.internal/tavily-v2",
    transportType: "Remote SSE",
    authToken: "tvly-live-••••••••9a2f",
    rateLimit: "120 calls / min",
    tools: [
      {
        name: "tavily_search",
        type: "Idempotent Query",
        description: "Executes optimized real-time web queries tuned for factual veracity and research citations.",
        schema: {
          type: "object",
          required: ["query"],
          properties: {
            query: { type: "string", description: "Search query formulation" },
            search_depth: { type: "string", enum: ["basic", "advanced"], default: "advanced" },
          },
        },
      },
      {
        name: "tavily_extract",
        type: "Markdown Ingestion",
        description: "Extracts clean Markdown and structured content graphs from scientific URLs.",
        schema: {
          type: "object",
          required: ["urls"],
          properties: { urls: { type: "array", items: { type: "string" } } },
        },
      },
    ],
  },
  {
    id: "exa",
    name: "Exa Neural MCP",
    code: "EX",
    status: "connected",
    description: "Embeddings-based semantic web crawl, academic domain clustering, and similarity retrieval.",
    latency: "18ms",
    transportUri: "mcp+https://gateway.internal/exa-v1",
    transportType: "Remote SSE",
    authToken: "exa-prod-••••••••c4e1",
    rateLimit: "90 calls / min",
    tools: [
      {
        name: "exa_semantic_search",
        type: "Vector Search",
        description: "High-dimensional embeddings search across indexed arXiv, Nature, and PubMed databases.",
        schema: {
          type: "object",
          required: ["query"],
          properties: { query: { type: "string" }, num_results: { type: "integer", default: 10 } },
        },
      },
    ],
  },
  {
    id: "firecrawl",
    name: "Firecrawl Scraper MCP",
    code: "FC",
    status: "connected",
    description: "Deep document crawling, LLM-clean Markdown transformation, and PDF AST parser.",
    latency: "42ms",
    transportUri: "docker://mcp-worker-fc:1.4",
    transportType: "Local Process",
    authToken: "mTLS Certificate",
    rateLimit: "60 calls / min",
    tools: [
      {
        name: "firecrawl_scrape_url",
        type: "Headless Scraper",
        description: "Parses complex web pages and tables into clean Markdown representations.",
        schema: {
          type: "object",
          required: ["url"],
          properties: { url: { type: "string" } },
        },
      },
    ],
  },
  {
    id: "github",
    name: "GitHub Enterprise MCP",
    code: "GH",
    status: "connected",
    description: "Source code AST parsing, commit verification, and scientific repository inspection.",
    latency: "88ms",
    transportUri: "api.github.com/mcp",
    transportType: "Remote SSE",
    authToken: "repo:read",
    rateLimit: "180 calls / min",
    tools: [
      {
        name: "github_search_code",
        type: "Code Search",
        description: "Searches open-source implementation repositories for algorithmic verification.",
        schema: {
          type: "object",
          required: ["q"],
          properties: { q: { type: "string" } },
        },
      },
    ],
  },
  {
    id: "kroki",
    name: "Kroki Diagram MCP",
    code: "KR",
    status: "connected",
    description: "Renders Mermaid, D2, PlantUML, C4, Graphviz, and BlockDiag architecture diagrams via kroki.io.",
    latency: "120ms",
    transportUri: "https://kroki.io",
    transportType: "Public HTTP",
    authToken: "No Key Required (Free Public API)",
    rateLimit: "Fair-use",
    tools: [
      {
        name: "kroki_render_diagram",
        type: "Diagram Renderer",
        description: "Converts Mermaid, D2, or PlantUML architecture markup into validated PNG/SVG images.",
        schema: {
          type: "object",
          required: ["diagram_source"],
          properties: {
            diagram_type: {
              type: "string",
              enum: ["mermaid", "d2", "plantuml", "c4plantuml", "graphviz", "blockdiag"],
              default: "mermaid",
            },
            diagram_source: { type: "string" },
            output_format: { type: "string", enum: ["png", "svg"], default: "png" },
          },
        },
      },
    ],
  },
];

export class MCPService {
  /**
   * Resolves and strictly authorizes the caller's access to a workspace for MCP operations.
   */
  static async resolveAuthorizedWorkspace(workspaceId, userId, allowedRoles = []) {
    if (!userId) {
      throw new AppError("Authentication required", 401, "UNAUTHORIZED");
    }

    let ws = null;
    if (!workspaceId || workspaceId === "ws_default_01") {
      const defaultWs = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
      ws = await prisma.workspace.findUnique({
        where: { id: defaultWs.id },
        include: { members: { where: { userId } } },
      });
    } else {
      ws = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: { members: { where: { userId } } },
      });
    }

    if (!ws) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    const isOwner = ws.ownerId === userId;
    const member = ws.members?.[0];
    if (!isOwner && !member) {
      throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    const effectiveRole = isOwner ? "OWNER" : member.role;
    if (allowedRoles.length > 0 && !allowedRoles.includes(effectiveRole)) {
      throw new AppError(
        `Insufficient workspace permissions. Required one of: ${allowedRoles.join(", ")}`,
        403,
        "INSUFFICIENT_ROLE"
      );
    }

    return { workspace: ws, role: effectiveRole };
  }

  /**
   * List all configured and discovered MCP servers authorized for the user's workspace
   */
  static async listServers(workspaceId, userId) {
    const { workspace } = await this.resolveAuthorizedWorkspace(workspaceId, userId);

    const dbServers = await prisma.mCPServer.findMany({
      where: { workspaceId: workspace.id },
      include: {
        tools: true,
        _count: {
          select: { tools: true, toolCalls: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    if (!dbServers || dbServers.length === 0) {
      return DEFAULT_MCP_SERVERS;
    }

    const mapped = dbServers.map((s) => ({
      id: s.id,
      name: s.name,
      code: s.name.slice(0, 2).toUpperCase(),
      status: (s.status || "CONNECTED").toLowerCase(),
      description: s.description || "Custom MCP server integration.",
      latency: "24ms",
      transportUri: s.endpoint,
      transportType: s.transport === "STREAMABLE_HTTP" ? "Remote HTTP" : s.transport,
      authToken: s.authType === "NONE" ? "Public" : "Configured",
      rateLimit: "100 calls / min",
      toolCount: s._count?.tools || s.tools?.length || 0,
      tools: s.tools?.map((t) => ({
        name: t.name,
        type: "MCP Tool",
        description: t.description || "Discovered MCP tool",
        schema: t.inputSchema || { type: "object", properties: {} },
      })) || [],
    }));

    // Merge with default providers
    const existingIds = new Set(mapped.map((m) => m.id.toLowerCase()));
    return [...mapped, ...DEFAULT_MCP_SERVERS.filter((d) => !existingIds.has(d.id.toLowerCase()))];
  }

  /**
   * List all discovered tools across MCP servers authorized for the user's workspace
   */
  static async listTools(workspaceId, userId, serverId = null) {
    const { workspace } = await this.resolveAuthorizedWorkspace(workspaceId, userId);

    const tools = await prisma.mCPTool.findMany({
      where: {
        server: { workspaceId: workspace.id },
        ...(serverId ? { serverId } : {}),
      },
      include: {
        server: {
          select: { name: true, status: true },
        },
      },
      orderBy: { name: "asc" },
    });

    if (!tools || tools.length === 0) {
      return DEFAULT_MCP_SERVERS.flatMap((s) =>
        s.tools.map((t) => ({
          id: t.name,
          name: t.name,
          description: t.description,
          serverName: s.name,
          parameters: t.schema || {},
          requiresApproval: false,
        }))
      );
    }

    return tools.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      serverName: t.server?.name || "Remote MCP",
      parameters: t.inputSchema || {},
      requiresApproval: false,
    }));
  }

  /**
   * Execute an MCP tool via AI Engine with strict workspace, role, and run ownership checks
   */
  static async executeTool({ toolName, arguments: args, parameters, runId, userId, workspaceId }) {
    const { workspace, role } = await this.resolveAuthorizedWorkspace(
      workspaceId,
      userId,
      ["OWNER", "ADMIN", "MEMBER"]
    );

    if (runId) {
      const { run } = await ResearchService.validateRunAccess(runId, userId);
      if (run.project?.workspaceId !== workspace.id) {
        throw new AppError(
          "Research run does not belong to the authorized workspace",
          403,
          "RUN_FORBIDDEN"
        );
      }
    }

    const toolArguments = args || parameters || {};
    return await AIEngineClient.post("/api/v1/mcp/invoke", {
      tool_name: toolName,
      arguments: toolArguments,
      run_id: runId || null,
      user_id: userId,
      workspace_id: workspace.id,
      workspace_role: role,
    });
  }

  /**
   * List recent tool call execution history scoped strictly to the authorized workspace
   */
  static async listToolCalls(workspaceId, userId, { limit = 20, offset = 0, toolName, status } = {}) {
    const { workspace } = await this.resolveAuthorizedWorkspace(workspaceId, userId);

    const where = {
      OR: [
        { server: { workspaceId: workspace.id } },
        { run: { project: { workspaceId: workspace.id } } },
      ],
      ...(toolName ? { toolName } : {}),
      ...(status ? { status } : {}),
    };

    const calls = await prisma.mCPToolCall.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
      include: {
        run: {
          select: { id: true, question: true },
        },
      },
    });

    const total = await prisma.mCPToolCall.count({ where });

    const mappedCalls = calls.map((c) => ({
      ...c,
      query: c.run?.question || "",
    }));

    return {
      calls: mappedCalls,
      total,
      page: Math.floor(offset / limit) + 1,
      limit,
    };
  }
}

