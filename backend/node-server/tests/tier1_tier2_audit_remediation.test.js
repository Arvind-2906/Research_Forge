import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { createRequire } from "node:module";

import { prisma } from "../src/services/prisma.js";
import { MemoryService } from "../src/services/memoryService.js";
import { KnowledgeGraphService } from "../src/services/knowledgeGraphService.js";
import { AIEngineClient } from "../src/services/aiEngineClient.js";
import { refreshJtiStore } from "../src/auth/refreshJtiStore.js";
import { auth } from "../src/auth/index.js";
import tokenRouter from "../src/auth/tokenRoutes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createRateLimiter } from "../src/middleware/rateLimiter.js";
import { isSafeUrl, isPrivateOrLoopbackIP, assertSafeResolvedUrl } from "../src/utils/security.js";
import { updateUserProfileSchema } from "../src/validators/userValidator.js";
import { createNodeSchema, updateNodeSchema } from "../src/validators/knowledgeGraphValidator.js";
import { sanitizeMarkdownUrl } from "../../../frontend/src/lib/urlSecurity.js";
import { isDemoAuthEnabled } from "../../../frontend/src/lib/demoAuthGuard.js";

const require = createRequire(import.meta.url);
const nextConfig = require("../../../frontend/next.config.js");

function makeMockRes() {
  const headers = {};
  const cookies = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    cookies,
    setHeader(name, val) {
      headers[String(name).toLowerCase()] = val;
    },
    cookie(name, val, opts) {
      cookies[name] = { val, opts };
    },
    clearCookie(name) {
      delete cookies[name];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

// ---------------------------------------------------------------------------
// CRIT-01 & HIGH-02: Memory Tenant Isolation & VIEWER RBAC Restrictions
// ---------------------------------------------------------------------------

test("CRIT-01 & HIGH-02: MemoryService enforces workspace isolation and blocks VIEWER writes", async () => {
  const cleanups = [];

  const origWorkspaceFindMany = prisma.workspace.findMany;
  const origWorkspaceFindUnique = prisma.workspace.findUnique;
  const origResearchMemoryCreate = prisma.researchMemory.create;
  const origAiPost = AIEngineClient.post;

  cleanups.push(() => {
    prisma.workspace.findMany = origWorkspaceFindMany;
    prisma.workspace.findUnique = origWorkspaceFindUnique;
    prisma.researchMemory.create = origResearchMemoryCreate;
    AIEngineClient.post = origAiPost;
  });

  try {
    let capturedSearchPayload = null;
    prisma.workspace.findMany = async () => [{ id: "ws_alpha" }];
    AIEngineClient.post = async (_endpoint, payload) => {
      capturedSearchPayload = payload;
      return { results: [] };
    };

    await MemoryService.searchMemories("user_1", { query: "secret roadmap" });
    assert.equal(capturedSearchPayload.user_id, "user_1");
    assert.deepEqual(capturedSearchPayload.workspace_ids, ["ws_alpha"]);

    // Non-member search for another workspace is blocked (403)
    prisma.workspace.findUnique = async () => ({
      id: "ws_beta",
      ownerId: "other_owner",
      members: [],
    });
    await assert.rejects(
      () => MemoryService.searchMemories("user_1", { query: "leak", workspaceId: "ws_beta" }),
      (err) => err.statusCode === 403
    );

    // VIEWER cannot create WORKSPACE-scoped memory (403), but CAN create USER-scoped memory
    prisma.workspace.findUnique = async () => ({
      id: "ws_alpha",
      ownerId: "owner_1",
      members: [{ userId: "viewer_1", role: "VIEWER" }],
    });
    await assert.rejects(
      () =>
        MemoryService.createMemory("viewer_1", {
          workspaceId: "ws_alpha",
          content: "unauthorized edit",
          scope: "WORKSPACE",
        }),
      (err) => err.statusCode === 403
    );

    prisma.researchMemory.create = async ({ data }) => ({ id: "mem_user_1", ...data });
    const personalMem = await MemoryService.createMemory("viewer_1", {
      content: "my personal note",
      scope: "USER",
    });
    assert.equal(personalMem.userId, "viewer_1");
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

// ---------------------------------------------------------------------------
// HIGH-02 & MED-04: KnowledgeGraphService VIEWER Restriction & workspace.id Fix
// ---------------------------------------------------------------------------

test("HIGH-02 & MED-04: KnowledgeGraphService blocks VIEWER sync and resolves ws_default_01 to real workspace.id", async () => {
  const origWorkspaceFindUnique = prisma.workspace.findUnique;
  const origWorkspaceFindFirst = prisma.workspace.findFirst;
  const origKgNodeCreate = prisma.knowledgeNode.create;
  const origAiPost = AIEngineClient.post;

  try {
    prisma.workspace.findUnique = async () => ({
      id: "ws_real_123",
      ownerId: "owner_1",
      members: [{ userId: "viewer_1", role: "VIEWER" }],
    });

    await assert.rejects(
      () => KnowledgeGraphService.syncCompletedRuns("viewer_1", "ws_real_123"),
      (err) => err.statusCode === 403
    );

    prisma.workspace.findUnique = async () => null;
    prisma.workspace.findFirst = async () => ({
      id: "ws_real_123",
      ownerId: "member_1",
      members: [{ userId: "member_1", role: "MEMBER" }],
    });

    let forwardedWsId = null;
    let persistedWsId = null;
    AIEngineClient.post = async (_endpoint, payload) => {
      forwardedWsId = payload.workspace_id;
      return {};
    };
    prisma.knowledgeNode.create = async ({ data }) => {
      persistedWsId = data.workspaceId;
      return { id: "kg_node_1", ...data };
    };

    await KnowledgeGraphService.createNode("member_1", { workspaceId: "ws_default_01", name: "Transformers" });
    assert.equal(forwardedWsId, "ws_real_123");
    assert.equal(persistedWsId, "ws_real_123");
  } finally {
    prisma.workspace.findUnique = origWorkspaceFindUnique;
    prisma.workspace.findFirst = origWorkspaceFindFirst;
    prisma.knowledgeNode.create = origKgNodeCreate;
    AIEngineClient.post = origAiPost;
  }
});

// ---------------------------------------------------------------------------
// HIGH-03: Redis Refresh JTI Replay Detection & Read-Only GET /session
// ---------------------------------------------------------------------------

test("HIGH-03: RefreshJtiStore uses Redis atomically for single-use rotation and GET /session does not mutate cookies", async () => {
  const activeMap = new Map();
  const consumedSets = new Map();
  const getSet = (k) => {
    if (!consumedSets.has(k)) consumedSets.set(k, new Set());
    return consumedSets.get(k);
  };

  const mockRedis = {
    status: "ready",
    async get(key) {
      return activeMap.has(key) ? activeMap.get(key) : null;
    },
    async sismember(key, val) {
      return getSet(key).has(val) ? 1 : 0;
    },
    async del(...keys) {
      let n = 0;
      for (const k of keys) {
        if (activeMap.delete(k)) n += 1;
        if (consumedSets.delete(k)) n += 1;
      }
      return n;
    },
    async eval(script, _numKeys, activeKey, consumedKey, hashArg) {
      if (script.includes("SET")) {
        const prev = activeMap.get(activeKey);
        if (prev && prev !== hashArg) getSet(consumedKey).add(prev);
        activeMap.set(activeKey, hashArg);
        return 1;
      }
      if (getSet(consumedKey).has(hashArg)) return [0, "REFRESH_TOKEN_REPLAY", 1];
      const active = activeMap.get(activeKey);
      if (active && active !== hashArg) return [0, "REFRESH_TOKEN_REPLAY", 1];
      getSet(consumedKey).add(hashArg);
      activeMap.delete(activeKey);
      return [1];
    },
  };

  refreshJtiStore.setRedisClient(mockRedis);
  try {
    await refreshJtiStore.registerActiveAsync("sess_redis_1", "jti_1", 60000);
    assert.equal((await refreshJtiStore.isValidForSessionAsync("sess_redis_1", "jti_1")).valid, true);

    const first = await refreshJtiStore.consumeAsync("sess_redis_1", "jti_1", 60000);
    assert.equal(first.valid, true);

    const replay = await refreshJtiStore.consumeAsync("sess_redis_1", "jti_1", 60000);
    assert.equal(replay.valid, false);
    assert.equal(replay.replay, true);
  } finally {
    refreshJtiStore.setRedisClient(null);
  }

  // Verify GET /session route handler sets ZERO cookies / does not rotate tokens
  const origGetSession = auth.api.getSession;
  const origPrismaSessionFindUnique = prisma.session.findUnique;
  auth.api.getSession = async () => ({
    user: { id: "u1", email: "u1@example.com", name: "User One" },
    session: { id: "sess_get_1", expiresAt: new Date(Date.now() + 3600_000) },
  });
  prisma.session.findUnique = async () => ({
    id: "sess_get_1",
    createdAt: new Date(Date.now() - 60_000),
    expiresAt: new Date(Date.now() + 3600_000),
    user: { id: "u1", email: "u1@example.com", name: "User One" },
  });

  try {
    const sessionLayer = tokenRouter.stack.find((l) => l.route?.path === "/session");
    assert.ok(sessionLayer);
    const handler = sessionLayer.route.stack[0].handle;

    const resNoCookie = makeMockRes();
    await handler({ headers: {} }, resNoCookie, (err) => {
      if (err) throw err;
    });
    assert.equal(resNoCookie.statusCode, 200);
    assert.equal(resNoCookie.body.hasRefreshCookie, false);
    assert.equal(resNoCookie.body.needsTokenExchange, true);
    assert.deepEqual(resNoCookie.cookies, {});
  } finally {
    auth.api.getSession = origGetSession;
    prisma.session.findUnique = origPrismaSessionFindUnique;
  }
});

// ---------------------------------------------------------------------------
// HIGH-04, MED-05 & LOW-02: XSS URL Sanitizers, Validators, CSP & Demo Guard
// ---------------------------------------------------------------------------

test("HIGH-04, MED-05 & LOW-02: Sanitizers, validators, CSP connect-src, and demo auth guard hold", async () => {
  assert.equal(sanitizeMarkdownUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeMarkdownUrl("data:text/html,<script>"), null);
  assert.equal(sanitizeMarkdownUrl("https://arxiv.org/abs/2401.00001"), "https://arxiv.org/abs/2401.00001");

  assert.equal(updateUserProfileSchema.safeParse({ image: "javascript:alert(1)" }).success, false);
  assert.equal(updateUserProfileSchema.safeParse({ image: "https://cdn.example.com/a.png" }).success, true);

  assert.equal(
    createNodeSchema.safeParse({ workspaceId: "ws1", name: "N", metadata: { url: "javascript:alert(1)" } }).success,
    false
  );
  assert.equal(
    createNodeSchema.safeParse({ workspaceId: "ws1", name: "N", metadata: { url: "doc://ws1/spec.pdf" } }).success,
    true
  );
  assert.equal(
    updateNodeSchema.safeParse({ metadata: { url: "data:text/plain,evil" } }).success,
    false
  );

  const hdrs = await nextConfig.headers();
  const cspHeader = hdrs[0].headers.find((h) => h.key === "Content-Security-Policy");
  assert.ok(cspHeader);
  const connectDirective = cspHeader.value
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith("connect-src"));
  assert.ok(connectDirective);
  // connect-src must never end with bare "https:" wildcard
  assert.equal(/\shttps:\s*$/.test(connectDirective) || connectDirective.includes(" https: "), false);

  assert.equal(isDemoAuthEnabled("development", undefined), false);
  assert.equal(isDemoAuthEnabled("development", "true"), true);
  assert.equal(isDemoAuthEnabled("production", "true"), false);
});

// ---------------------------------------------------------------------------
// MED-03, MED-04 & LOW-03: IPv6/CGNAT SSRF, Production Error Hiding & Lua RL
// ---------------------------------------------------------------------------

test("MED-03, MED-04 & LOW-03: IPv6 SSRF, production 500 hiding, and atomic Redis Lua RL", async () => {
  assert.equal(isPrivateOrLoopbackIP("[::1]"), true);
  assert.equal(isSafeUrl("http://[::1]/admin"), false);
  assert.equal(isSafeUrl("http://[::ffff:127.0.0.1]/"), false);
  assert.equal(isSafeUrl("http://[::ffff:7f00:1]/"), false);
  assert.equal(isSafeUrl("http://100.64.0.1/internal"), false);
  assert.equal(isSafeUrl("https://example.com/research"), true);

  const origLookup = dns.lookup;
  dns.lookup = async () => [{ address: "127.0.0.1", family: 4 }];
  try {
    assert.equal(await assertSafeResolvedUrl("https://rebind.example.com/"), false);
  } finally {
    dns.lookup = origLookup;
  }

  // Production 500 hides internal Prisma/DB text
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const res = makeMockRes();
    errorHandler(
      new Error("PrismaClientKnownRequestError on table ResearchMemory host internal-db:5432"),
      { method: "GET", url: "/api/test", originalUrl: "/api/test" },
      res,
      () => {}
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error.message, "An unexpected internal server error occurred");
    assert.equal(JSON.stringify(res.body).includes("ResearchMemory"), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // Atomic Lua Redis rate limiter
  let evalCalled = 0;
  let count = 0;
  const luaMockRedis = {
    status: "ready",
    async eval(script, numKeys, _key, windowMs) {
      evalCalled += 1;
      assert.ok(script.includes("PEXPIRE"));
      assert.equal(numKeys, 1);
      count += 1;
      return [count, Number(windowMs)];
    },
  };
  const rl = createRateLimiter({ windowMs: 10000, max: 1, prefix: "test:lua", redisClient: luaMockRedis });
  const runRl = () =>
    new Promise((resolve) => {
      const res = makeMockRes();
      rl({ user: { id: "u1" }, headers: { "x-test-rate-limit": "true" } }, res, (err) => resolve(err || null));
    });
  assert.equal(await runRl(), null);
  const blockedErr = await runRl();
  assert.equal(blockedErr?.statusCode, 429);
  assert.equal(evalCalled, 2);
});
