import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import express from "express";

import app from "../src/app.js";
import { prisma } from "../src/services/prisma.js";
import { ResearchService } from "../src/services/researchService.js";
import { ReportService } from "../src/services/reportService.js";
import { DocumentService } from "../src/services/documentService.js";
import { KnowledgeGraphService } from "../src/services/knowledgeGraphService.js";
import { WorkspaceService } from "../src/services/workspaceService.js";
import { requireWorkspaceMember } from "../src/middleware/workspaceAuth.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createRateLimiter, researchLimiter } from "../src/middleware/rateLimiter.js";
import { updateReportSchema, addCitationSchema } from "../src/validators/reportValidator.js";
import { createRunSchema } from "../src/validators/researchValidator.js";
import { uploadDocumentSchema } from "../src/validators/documentValidator.js";
import { signJwtToken } from "../src/auth/tokens.js";
import { logger } from "../src/utils/logger.js";
import { AIEngineClient } from "../src/services/aiEngineClient.js";
import { resolveLocalDemoSession, isDemoAuthEnabled } from "../../../frontend/src/lib/demoAuthGuard.js";

const require = createRequire(import.meta.url);
const nextConfig = require("../../../frontend/next.config.js");

function invokeApp(targetApp, { method = "GET", path: reqPath = "/", headers = {}, body = undefined, remoteAddress = "10.10.10.10" } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = remoteAddress;
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = reqPath;

    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = String(v);
    }

    let rawBody = null;
    if (body !== undefined) {
      rawBody = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(JSON.stringify(body), "utf8");
      if (!normalizedHeaders["content-type"]) normalizedHeaders["content-type"] = "application/json";
      normalizedHeaders["content-length"] = String(rawBody.length);
    }
    req.headers = normalizedHeaders;

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || "utf8"));
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || "utf8"));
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

    targetApp.handle(req, res, (err) => {
      if (err) return reject(err);
      if (!res.finished) {
        res.statusCode = 404;
        res.end("Not Found");
      }
    });

    process.nextTick(() => {
      if (rawBody) req.push(rawBody);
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
// MED-01: RBAC on Destructive Mutations & Workspace-Scoped deleteAllRuns
// ---------------------------------------------------------------------------

test("MED-01: Destructive deletes enforce OWNER/ADMIN/creator RBAC, deny MEMBER/VIEWER, and scope deleteAllRuns", async () => {
  const cleanups = [];
  const makeWs = (roleForUserB) => ({
    id: "ws_1",
    ownerId: "owner_1",
    members:
      roleForUserB === "NONE"
        ? []
        : [{ userId: "actor_1", role: roleForUserB }],
  });

  let activeWs = makeWs("MEMBER");
  let deleteManyWhere = null;

  installMethodMock(prisma.workspace, "findUnique", async ({ where }) => (where.id === "ws_1" ? activeWs : null), cleanups);
  installMethodMock(
    prisma.researchRun,
    "findUnique",
    async () => ({
      id: "run_1",
      requestedById: "other_user",
      project: { workspace: activeWs },
    }),
    cleanups
  );
  installMethodMock(prisma.researchRun, "delete", async ({ where }) => ({ id: where.id }), cleanups);
  installMethodMock(
    prisma.researchRun,
    "deleteMany",
    async ({ where }) => {
      deleteManyWhere = where;
      return { count: 3 };
    },
    cleanups
  );
  installMethodMock(
    prisma.researchReport,
    "findFirst",
    async () => ({
      id: "rep_1",
      run: { requestedById: "other_user", project: { workspace: activeWs } },
    }),
    cleanups
  );
  installMethodMock(prisma.researchReport, "delete", async () => ({ id: "rep_1" }), cleanups);
  installMethodMock(
    prisma.documentAsset,
    "findUnique",
    async () => ({
      id: "doc_1",
      uploadedById: "other_user",
      workspace: activeWs,
    }),
    cleanups
  );
  installMethodMock(prisma.documentAsset, "delete", async () => ({ id: "doc_1" }), cleanups);
  installMethodMock(
    prisma.knowledgeNode,
    "findUnique",
    async () => ({
      id: "node_1",
      workspaceId: "ws_1",
      metadata: { createdById: "other_user" },
    }),
    cleanups
  );
  installMethodMock(prisma.knowledgeNode, "delete", async () => ({ id: "node_1" }), cleanups);
  installMethodMock(
    prisma.knowledgeEdge,
    "findUnique",
    async () => ({
      id: "edge_1",
      metadata: { createdById: "other_user" },
      sourceNode: { workspaceId: "ws_1" },
    }),
    cleanups
  );
  installMethodMock(prisma.knowledgeEdge, "delete", async () => ({ id: "edge_1" }), cleanups);

  try {
    // 1. MEMBER cannot delete resources created by another user
    activeWs = makeWs("MEMBER");
    for (const op of [
      () => ResearchService.deleteRun("run_1", "actor_1"),
      () => ReportService.deleteReport("rep_1", "actor_1"),
      () => DocumentService.deleteDocument("doc_1", "actor_1"),
      () => KnowledgeGraphService.deleteNode("actor_1", "node_1"),
      () => KnowledgeGraphService.deleteEdge("actor_1", "edge_1"),
      () => ResearchService.deleteAllRuns("actor_1", "ws_1"),
    ]) {
      await assert.rejects(op, (err) => err.statusCode === 403 && err.code === "INSUFFICIENT_ROLE");
    }

    // 2. VIEWER cannot perform any destructive operation even if marked creator
    activeWs = makeWs("VIEWER");
    for (const op of [
      () => ResearchService.deleteRun("run_1", "actor_1"),
      () => ReportService.deleteReport("rep_1", "actor_1"),
      () => DocumentService.deleteDocument("doc_1", "actor_1"),
      () => KnowledgeGraphService.deleteNode("actor_1", "node_1"),
      () => KnowledgeGraphService.deleteEdge("actor_1", "edge_1"),
      () => ResearchService.deleteAllRuns("actor_1", "ws_1"),
    ]) {
      await assert.rejects(op, (err) => err.statusCode === 403 && err.code === "INSUFFICIENT_ROLE");
    }

    // 3. ADMIN can delete any workspace artifact & run workspace-scoped deleteAllRuns
    activeWs = makeWs("ADMIN");
    await ResearchService.deleteRun("run_1", "actor_1");
    await ReportService.deleteReport("rep_1", "actor_1");
    await DocumentService.deleteDocument("doc_1", "actor_1");
    await KnowledgeGraphService.deleteNode("actor_1", "node_1");
    await KnowledgeGraphService.deleteEdge("actor_1", "edge_1");
    const delRes = await ResearchService.deleteAllRuns("actor_1", "ws_1");
    assert.equal(delRes.count, 3);
    assert.deepEqual(deleteManyWhere, { project: { workspaceId: "ws_1" } });

    // 4. OWNER can perform destructive deletes
    activeWs = { id: "ws_1", ownerId: "actor_1", members: [] };
    const delOwner = await ResearchService.deleteAllRuns("actor_1", "ws_1");
    assert.equal(delOwner.count, 3);

    // 5. deleteAllRuns requires explicit non-default workspaceId and returns 404 when unknown
    await assert.rejects(
      () => ResearchService.deleteAllRuns("actor_1", undefined),
      (err) => err.statusCode === 400 && err.code === "MISSING_WORKSPACE_ID"
    );
    await assert.rejects(
      () => ResearchService.deleteAllRuns("actor_1", "ws_missing"),
      (err) => err.statusCode === 404 && err.code === "WORKSPACE_NOT_FOUND"
    );
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

// ---------------------------------------------------------------------------
// MED-02: Strict Zod Validation on Report & Research Config Schemas
// ---------------------------------------------------------------------------

test("MED-02: Report schemas & Research createRunSchema enforce strict allowlists and reject unknown fields", () => {
  // Invalid report status
  assert.throws(() => updateReportSchema.parse({ status: "PUBLISHED_BYPASS" }));
  // Oversized report body (> 500k)
  assert.throws(() => updateReportSchema.parse({ contentMarkdown: "a".repeat(500001) }));
  // Unknown report field
  assert.throws(() => updateReportSchema.parse({ title: "OK", injectedField: true }));
  // Valid report update
  const validUpdate = updateReportSchema.parse({ title: "Final Report", status: "COMPLETED" });
  assert.equal(validUpdate.status, "COMPLETED");

  // Invalid citation (javascript URI & unknown keys)
  assert.throws(() => addCitationSchema.parse({ locator: "javascript:alert(1)" }));
  assert.throws(() => addCitationSchema.parse({ citationText: "Quote", extra: 1 }));
  const validCit = addCitationSchema.parse({ citationText: "Empirical quote", locator: "https://arxiv.org/abs/2401.00001" });
  assert.equal(validCit.locator, "https://arxiv.org/abs/2401.00001");

  // Research createRunSchema rejects unknown configuration keys & unsupported model IDs
  assert.throws(() =>
    createRunSchema.parse({
      question: "Test?",
      configuration: { unknownBudgetOverride: 999999 },
    })
  );
  assert.throws(() =>
    createRunSchema.parse({
      question: "Test?",
      configuration: {
        modelRouting: { synthesizerModel: "unapproved/fake-model" },
      },
    })
  );

  // Valid research configuration passes
  const validRun = createRunSchema.parse({
    question: "Analyze quantum error correction",
    configuration: {
      researchDepth: "deep",
      searchEngines: ["tavily", "exa"],
      autoApprovePlan: false,
      maxIterations: 2,
      domains: ["Physics"],
      strictVerification: true,
      contradictionGate: "autonomous",
      consensusThreshold: 85,
      modelRouting: {
        synthesizerModel: "openai/gpt-oss-120b",
        verifierModel: "openai/gpt-oss-20b",
        embeddingModel: "BAAI/bge-small-en-v1.5",
        failoverEnabled: true,
      },
    },
  });
  assert.equal(validRun.configuration.researchDepth, "deep");
  assert.equal(validRun.configuration.modelRouting.synthesizerModel, "openai/gpt-oss-120b");
});

// ---------------------------------------------------------------------------
// MED-04: Security Headers on Express & Next.js Config
// ---------------------------------------------------------------------------

test("MED-04: Express and Next.js configurations emit required HTTP security headers", async () => {
  const res = await invokeApp(app, { path: "/health" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["x-powered-by"], undefined);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["x-frame-options"], "DENY");
  assert.equal(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert.ok(String(res.headers["content-security-policy"] || "").includes("frame-ancestors 'none'"));

  const nextHeadersList = await nextConfig.headers();
  const rootRule = nextHeadersList.find((r) => r.source === "/(.*)");
  assert.ok(rootRule);
  const headerMap = Object.fromEntries(rootRule.headers.map((h) => [h.key, h.value]));
  assert.equal(headerMap["X-Frame-Options"], "DENY");
  assert.equal(headerMap["X-Content-Type-Options"], "nosniff");
  assert.equal(headerMap["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.ok(headerMap["Content-Security-Policy"].includes("frame-ancestors 'none'"));
  assert.ok(headerMap["Content-Security-Policy"].includes("https://fonts.googleapis.com"));
  assert.ok(headerMap["Content-Security-Policy"].includes("https://fonts.gstatic.com"));
});

// ---------------------------------------------------------------------------
// MED-05: Post-Auth User Rate Limiting, Mounted Endpoints & Shared Redis Store
// ---------------------------------------------------------------------------

test("MED-05: Post-auth user rate limits return 429 per-user, support shared Redis, and mount on expensive routes", async () => {
  // 1. Shared Redis-backed limit across two separate middleware instances
  const redisHash = new Map();
  const mockRedis = {
    status: "ready",
    multi() {
      const ops = [];
      return {
        incr(key) {
          ops.push(["incr", key]);
          return this;
        },
        pttl(key) {
          ops.push(["pttl", key]);
          return this;
        },
        async exec() {
          const out = [];
          for (const [op, key] of ops) {
            if (op === "incr") {
              const nextVal = (redisHash.get(key) || 0) + 1;
              redisHash.set(key, nextVal);
              out.push([null, nextVal]);
            } else {
              out.push([null, 50000]);
            }
          }
          return out;
        },
      };
    },
    async pexpire() {
      return 1;
    },
  };

  const instance1 = createRateLimiter({ windowMs: 60000, max: 2, prefix: "test:rl", redisClient: mockRedis });
  const instance2 = createRateLimiter({ windowMs: 60000, max: 2, prefix: "test:rl", redisClient: mockRedis });

  const runMiddleware = (mw, reqObj) =>
    new Promise((resolve) => {
      const resObj = { setHeader() {} };
      mw(reqObj, resObj, (err) => resolve(err || null));
    });

  const reqA = { user: { id: "user_A" }, headers: { "x-test-rate-limit": "true" } };
  const reqB = { user: { id: "user_B" }, headers: { "x-test-rate-limit": "true" } };

  assert.equal(await runMiddleware(instance1, reqA), null);
  assert.equal(await runMiddleware(instance2, reqA), null);
  const thirdErr = await runMiddleware(instance1, reqA);
  assert.equal(thirdErr?.statusCode, 429);
  // Independent user_B still succeeds
  assert.equal(await runMiddleware(instance2, reqB), null);

  // 2. Verify researchLimiter is actually mounted on /api/research/runs, /api/documents/upload, /api/mcp/execute
  const cleanups = [];
  const sessions = {
    sess_rl: {
      id: "sess_rl",
      userId: "user_rl",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_rl", email: "rl@example.com" },
    },
  };
  installMethodMock(prisma.session, "findUnique", async ({ where }) => sessions[where.id] || null, cleanups);

  const token = signJwtToken({ sub: "user_rl", sid: "sess_rl", type: "access" }, 900).token;
  const headers = {
    Authorization: `Bearer ${token}`,
    "x-test-rate-limit": "true",
  };

  try {
    let saw429 = false;
    // Trigger 31 lightweight invalid payloads (validation runs in controller AFTER researchLimiter!)
    for (let i = 0; i < 31; i++) {
      const r = await invokeApp(app, {
        method: "POST",
        path: "/api/research/runs",
        headers,
        body: { configuration: { unknownField: true } },
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, "Expected 429 on /api/research/runs after exceeding researchLimiter");

    // Exhausted user_rl quota must also throttle /api/documents/upload & /api/mcp/execute cleanly
    const upload429 = await invokeApp(app, {
      method: "POST",
      path: "/api/documents/upload",
      headers,
      body: { fileName: "doc.txt", contentText: "hello" },
    });
    assert.equal(upload429.status, 429);

    const mcp429 = await invokeApp(app, {
      method: "POST",
      path: "/api/mcp/execute",
      headers,
      body: { toolName: "tavily_search", parameters: { query: "x" } },
    });
    assert.equal(mcp429.status, 429);
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

// ---------------------------------------------------------------------------
// MED-06: Node Upload Validation (Base64 Decoded Bytes & Filename Traversal)
// ---------------------------------------------------------------------------

test("MED-06: uploadDocumentSchema rejects traversal filenames, malformed base64, and oversized decoded payloads", () => {
  assert.throws(() =>
    uploadDocumentSchema.parse({ fileName: "../../.env", contentText: "secret" })
  );
  assert.throws(() =>
    uploadDocumentSchema.parse({ fileName: "evil.exe", mimeType: "application/x-msdownload", contentText: "mz" })
  );
  assert.throws(() =>
    uploadDocumentSchema.parse({ fileName: "paper.pdf", contentBase64: "not!valid!base64!!!" })
  );

  // Over 10 MB decoded bytes (10*1024*1024 + 3 bytes -> ~14MB base64)
  const overMaxB64 = Buffer.alloc(10 * 1024 * 1024 + 3, 65).toString("base64");
  assert.throws(() =>
    uploadDocumentSchema.parse({
      fileName: "huge.pdf",
      mimeType: "application/pdf",
      contentBase64: overMaxB64,
    })
  );

  const valid = uploadDocumentSchema.parse({
    fileName: "paper_2026.pdf",
    mimeType: "application/pdf",
    contentBase64: Buffer.from("%PDF-1.4\nhello").toString("base64"),
  });
  assert.equal(valid.fileName, "paper_2026.pdf");
});

// ---------------------------------------------------------------------------
// LOW-01, LOW-02, LOW-03: 404 Non-Existent Workspace, Safe Health Errors, Production Demo Guard
// ---------------------------------------------------------------------------

test("LOW-01: Non-existent workspaceId returns 404 WORKSPACE_NOT_FOUND instead of default fallback", async () => {
  const cleanups = [];
  let fallbackCalled = false;

  installMethodMock(
    prisma.workspace,
    "findUnique",
    async ({ where }) => (where.id === "ws_default" ? { id: "ws_default", ownerId: "user_1", members: [] } : null),
    cleanups
  );
  installMethodMock(
    WorkspaceService,
    "getOrCreateDefaultWorkspace",
    async (userId) => {
      fallbackCalled = true;
      return { id: "ws_default", ownerId: userId, members: [] };
    },
    cleanups
  );

  const testApp = express();
  testApp.use((req, _res, next) => {
    req.user = { id: "user_1" };
    next();
  });
  testApp.get("/workspaces/:workspaceId/test", requireWorkspaceMember(), (_req, res) => res.json({ ok: true }));
  testApp.use(errorHandler);

  try {
    const res = await invokeApp(testApp, { path: "/workspaces/nonexistent_ws_id/test" });
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, "WORKSPACE_NOT_FOUND");
    assert.equal(fallbackCalled, false);

    await assert.rejects(
      () => WorkspaceService.getWorkspaceById("nonexistent_ws_id", "user_1"),
      (err) => err.statusCode === 404 && err.code === "WORKSPACE_NOT_FOUND"
    );

    // Omitting workspaceId still preserves legitimate default workspace flow
    const rootApp = express();
    rootApp.use((req, _res, next) => {
      req.user = { id: "user_1" };
      next();
    });
    rootApp.get("/ws-default", requireWorkspaceMember(), (req, res) => res.json({ wsId: req.workspace.id }));
    const okDefault = await invokeApp(rootApp, { path: "/ws-default" });
    assert.equal(okDefault.status, 200);
    assert.equal(okDefault.json.wsId, "ws_default");
    assert.equal(fallbackCalled, true);
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

test("LOW-02 & LOW-03: /ready hides DB error details, logger scrubs DB credentials, and production blocks localStorage demo bypass", async () => {
  const cleanups = [];
  installMethodMock(
    prisma,
    "$queryRaw",
    async () => {
      throw new Error("connect ECONNREFUSED postgresql://neondb_owner:topSecret@internal-neon.aws:5432/neondb");
    },
    cleanups
  );

  // Capture logs cleanly
  const loggedLines = [];
  const origErr = console.error;
  console.error = (...args) => loggedLines.push(args.join(" "));
  cleanups.push(() => {
    console.error = origErr;
  });

  try {
    const readyRes = await invokeApp(app, { path: "/ready" });
    assert.equal(readyRes.status, 503);
    assert.equal(readyRes.json.error, "Service dependency unavailable");
    assert.ok(!readyRes.text.includes("topSecret"));
    assert.ok(!readyRes.text.includes("internal-neon.aws"));

    // Verify logger scrubs credentials even with compound key names & DB URLs
    logger.error("Auth failed Bearer secretToken123 on postgresql://user:dbPass99@db.host:5432/app", {
      myApiSecret: "should-be-redacted",
    });
    const combinedLogs = loggedLines.join("\n");
    assert.ok(!combinedLogs.includes("secretToken123"));
    assert.ok(!combinedLogs.includes("dbPass99"));
    assert.ok(!combinedLogs.includes("should-be-redacted"));
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }

  // LOW-03 / LOW-02: Production ignores localStorage demo flag; dev requires explicit opt-in flag
  const demoUser = { id: "usr_lead_01", name: "Demo" };
  const demoMeta = { isDemo: true, maxExpiresAt: new Date(Date.now() + 3600_000).toISOString() };
  assert.equal(isDemoAuthEnabled("production", "true"), false);
  assert.equal(resolveLocalDemoSession(demoUser, demoMeta, "production", Date.now(), "true"), null);
  assert.equal(isDemoAuthEnabled("development"), false);
  assert.equal(isDemoAuthEnabled("development", "true"), true);
  assert.ok(resolveLocalDemoSession(demoUser, demoMeta, "development", Date.now(), "true"));
});
