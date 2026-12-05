import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import express from "express";

import { config, validateEnv } from "../src/config/index.js";
import { requireInternalServiceAuth } from "../src/middleware/auth.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import mcpRouter from "../src/routes/mcpRoutes.js";
import { signJwtToken } from "../src/auth/tokens.js";
import { prisma } from "../src/services/prisma.js";
import { WorkspaceService } from "../src/services/workspaceService.js";
import { ResearchService } from "../src/services/researchService.js";
import { AIEngineClient } from "../src/services/aiEngineClient.js";

function buildBaseEnv(overrides = {}) {
  return {
    NODE_ENV: "test",
    PORT: "5000",
    DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    BETTER_AUTH_SECRET: "test-better-auth-secret-32chars-minimum",
    INTERNAL_SERVICE_SECRET: "test-internal-service-secret-32chars-min",
    ...overrides,
  };
}

function makeMcpTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/mcp", mcpRouter);
  app.use(errorHandler);
  return app;
}

/**
 * Dispatches an HTTP request directly through Express without opening a TCP socket.
 */
function invokeApp(app, { method = "GET", path = "/", headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = path;

    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = String(v);
    }

    let rawBody = null;
    if (body !== undefined) {
      rawBody = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(JSON.stringify(body), "utf8");
      if (!normalizedHeaders["content-type"]) {
        normalizedHeaders["content-type"] = "application/json";
      }
      normalizedHeaders["content-length"] = String(rawBody.length);
    }
    req.headers = normalizedHeaders;

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || "utf8"));
      }
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || "utf8"));
      }
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      res.finished = true;
      const text = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, text, json, headers: res.getHeaders() });
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    process.nextTick(() => {
      if (rawBody) {
        req.push(rawBody);
      }
      req.push(null);
    });
  });
}

function installMethodMock(target, methodName, mockFn, cleanup) {
  const original = target[methodName];
  target[methodName] = mockFn;
  cleanup.push(() => {
    target[methodName] = original;
  });
}

// ---------------------------------------------------------------------------
// CRIT-02: Missing/Weak Secret Fail-Fast & Timing-Safe Rotation Auth
// ---------------------------------------------------------------------------

test("CRIT-02: validateEnv rejects missing or weak INTERNAL_SERVICE_SECRET", () => {
  assert.throws(() => validateEnv(buildBaseEnv({ INTERNAL_SERVICE_SECRET: undefined })));
  assert.throws(() => validateEnv(buildBaseEnv({ INTERNAL_SERVICE_SECRET: "" })));
  assert.throws(() => validateEnv(buildBaseEnv({ INTERNAL_SERVICE_SECRET: "short-secret-123" })));
  assert.throws(() =>
    validateEnv(buildBaseEnv({ INTERNAL_SERVICE_SECRET_NEXT: "too-short-next" }))
  );

  const valid = validateEnv(
    buildBaseEnv({
      INTERNAL_SERVICE_SECRET_NEXT: "rotated-next-internal-secret-32chars!",
    })
  );
  assert.ok(valid.INTERNAL_SERVICE_SECRET.length >= 32);
});

test("CRIT-02: requireInternalServiceAuth supports constant-time match, rotation secret, and blocks unequal lengths", async () => {
  const originalPrimary = config.INTERNAL_SERVICE_SECRET;
  const originalNext = config.INTERNAL_SERVICE_SECRET_NEXT;
  config.INTERNAL_SERVICE_SECRET = "primary-node-secret-at-least-32-chars!";
  config.INTERNAL_SERVICE_SECRET_NEXT = "rotated-node-secret-at-least-32-chars!";

  const testApp = express();
  testApp.get("/internal", requireInternalServiceAuth, (_req, res) => {
    res.json({ success: true });
  });
  testApp.use(errorHandler);

  try {
    const missing = await invokeApp(testApp, { path: "/internal" });
    assert.equal(missing.status, 403);

    const shortKey = await invokeApp(testApp, {
      path: "/internal",
      headers: { "X-Internal-Service-Key": "short" },
    });
    assert.equal(shortKey.status, 403);

    const wrongSameLen = await invokeApp(testApp, {
      path: "/internal",
      headers: { "X-Internal-Service-Key": "x".repeat(config.INTERNAL_SERVICE_SECRET.length) },
    });
    assert.equal(wrongSameLen.status, 403);
    assert.ok(!wrongSameLen.text.includes(config.INTERNAL_SERVICE_SECRET));

    const primaryOk = await invokeApp(testApp, {
      path: "/internal",
      headers: { "X-Internal-Service-Key": config.INTERNAL_SERVICE_SECRET },
    });
    assert.equal(primaryOk.status, 200);

    const rotatedOk = await invokeApp(testApp, {
      path: "/internal",
      headers: { "X-Internal-Service-Key": config.INTERNAL_SERVICE_SECRET_NEXT },
    });
    assert.equal(rotatedOk.status, 200);
  } finally {
    config.INTERNAL_SERVICE_SECRET = originalPrimary;
    config.INTERNAL_SERVICE_SECRET_NEXT = originalNext;
  }
});

// ---------------------------------------------------------------------------
// HIGH-01: Workspace Isolation, RBAC & Validation on MCP Endpoints
// ---------------------------------------------------------------------------

test("HIGH-01: Cross-tenant MCP access blocked, strict RBAC enforced, and Zod validates inputs", async () => {
  const cleanups = [];
  const workspaces = {
    ws_A: { id: "ws_A", ownerId: "user_A", name: "Workspace A" },
    ws_B: { id: "ws_B", ownerId: "user_B", name: "Workspace B" },
  };
  const memberships = {
    ws_A: [],
    ws_B: [{ userId: "user_viewer", role: "VIEWER" }],
  };
  const sessions = {
    sess_A: {
      id: "sess_A",
      userId: "user_A",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_A", email: "a@example.com" },
    },
    sess_B: {
      id: "sess_B",
      userId: "user_B",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_B", email: "b@example.com" },
    },
    sess_viewer: {
      id: "sess_viewer",
      userId: "user_viewer",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_viewer", email: "viewer@example.com" },
    },
  };

  let capturedCallsWhere = null;
  let capturedAiPayload = null;

  installMethodMock(
    prisma.session,
    "findUnique",
    async ({ where }) => sessions[where.id] || null,
    cleanups
  );

  installMethodMock(
    prisma.workspace,
    "findUnique",
    async ({ where, include }) => {
      const ws = workspaces[where.id];
      if (!ws) return null;
      const targetUserId = include?.members?.where?.userId;
      const members = targetUserId
        ? (memberships[ws.id] || []).filter((m) => m.userId === targetUserId)
        : [];
      return { ...ws, members };
    },
    cleanups
  );

  installMethodMock(
    WorkspaceService,
    "getOrCreateDefaultWorkspace",
    async (userId) => (userId === "user_A" ? workspaces.ws_A : workspaces.ws_B),
    cleanups
  );

  installMethodMock(
    prisma.mCPServer,
    "findMany",
    async ({ where }) => {
      assert.equal(where.workspaceId, "ws_B");
      return [];
    },
    cleanups
  );

  installMethodMock(
    prisma.mCPTool,
    "findMany",
    async ({ where }) => {
      assert.equal(where.server.workspaceId, "ws_B");
      return [];
    },
    cleanups
  );

  installMethodMock(
    prisma.mCPToolCall,
    "findMany",
    async ({ where }) => {
      capturedCallsWhere = where;
      return [];
    },
    cleanups
  );

  installMethodMock(prisma.mCPToolCall, "count", async () => 0, cleanups);

  installMethodMock(
    ResearchService,
    "validateRunAccess",
    async (runId, userId) => {
      if (runId === "run_A" && userId === "user_B") {
        const err = new Error("Forbidden");
        err.statusCode = 403;
        err.errorCode = "RUN_FORBIDDEN";
        throw err;
      }
      return {
        run: {
          id: runId,
          project: { workspaceId: runId === "run_A" ? "ws_A" : "ws_B" },
        },
      };
    },
    cleanups
  );

  installMethodMock(
    AIEngineClient,
    "post",
    async (_path, payload) => {
      capturedAiPayload = payload;
      return { success: true, status: "COMPLETED", result: { ok: true } };
    },
    cleanups
  );

  const tokenA = signJwtToken({ sub: "user_A", sid: "sess_A", type: "access" }, 900).token;
  const tokenB = signJwtToken({ sub: "user_B", sid: "sess_B", type: "access" }, 900).token;
  const tokenViewer = signJwtToken({ sub: "user_viewer", sid: "sess_viewer", type: "access" }, 900).token;

  const mcpApp = makeMcpTestApp();

  try {
    // 1. User B cannot access Workspace A servers, tools, or call logs
    const bServers = await invokeApp(mcpApp, {
      path: "/api/mcp/servers",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_A" },
    });
    assert.equal(bServers.status, 403);

    const bTools = await invokeApp(mcpApp, {
      path: "/api/mcp/tools",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_A" },
    });
    assert.equal(bTools.status, 403);

    const bCallsCross = await invokeApp(mcpApp, {
      path: "/api/mcp/calls",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_A" },
    });
    assert.equal(bCallsCross.status, 403);

    // 2. Omitting x-workspace-id scopes queries to User B's own workspace (never unscoped `{}`)
    const bCallsOwn = await invokeApp(mcpApp, {
      path: "/api/mcp/calls",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(bCallsOwn.status, 200);
    assert.deepEqual(capturedCallsWhere.OR, [
      { server: { workspaceId: "ws_B" } },
      { run: { project: { workspaceId: "ws_B" } } },
    ]);

    // 3. Unknown workspaceId returns 404 WORKSPACE_NOT_FOUND
    const unknownWs = await invokeApp(mcpApp, {
      path: "/api/mcp/servers",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_does_not_exist" },
    });
    assert.equal(unknownWs.status, 404);

    // 4. User B cannot execute tool inside Workspace A or against User A's runId
    const bExecWsA = await invokeApp(mcpApp, {
      method: "POST",
      path: "/api/mcp/execute",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_A" },
      body: { toolName: "tavily_search", parameters: { query: "test" } },
    });
    assert.equal(bExecWsA.status, 403);

    const bExecRunA = await invokeApp(mcpApp, {
      method: "POST",
      path: "/api/mcp/execute",
      headers: { Authorization: `Bearer ${tokenB}`, "x-workspace-id": "ws_B" },
      body: { toolName: "tavily_search", parameters: { query: "test" }, runId: "run_A" },
    });
    assert.equal(bExecRunA.status, 403);

    // 5. Read-only VIEWER role is rejected with 403 INSUFFICIENT_ROLE on tool execution
    const viewerExec = await invokeApp(mcpApp, {
      method: "POST",
      path: "/api/mcp/execute",
      headers: { Authorization: `Bearer ${tokenViewer}`, "x-workspace-id": "ws_B" },
      body: { toolName: "tavily_search", parameters: { query: "test" } },
    });
    assert.equal(viewerExec.status, 403);
    assert.equal(viewerExec.json.error.code, "INSUFFICIENT_ROLE");

    // 6. Invalid Zod payloads fail cleanly with 400
    const badExecute = await invokeApp(mcpApp, {
      method: "POST",
      path: "/api/mcp/execute",
      headers: { Authorization: `Bearer ${tokenA}`, "x-workspace-id": "ws_A" },
      body: { toolName: "invalid tool name!!", parameters: "not-an-object" },
    });
    assert.equal(badExecute.status, 400);

    // 7. Authorized User A succeeds and forwards workspace_role + workspace_id
    const ownerExec = await invokeApp(mcpApp, {
      method: "POST",
      path: "/api/mcp/execute",
      headers: { Authorization: `Bearer ${tokenA}`, "x-workspace-id": "ws_A" },
      body: { toolName: "tavily_search", parameters: { query: "quantum" } },
    });
    assert.equal(ownerExec.status, 200);
    assert.equal(capturedAiPayload.workspace_id, "ws_A");
    assert.equal(capturedAiPayload.workspace_role, "OWNER");
    assert.equal(capturedAiPayload.user_id, "user_A");
  } finally {
    while (cleanups.length > 0) {
      cleanups.pop()();
    }
  }
});
