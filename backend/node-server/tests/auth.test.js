import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import app from "../src/app.js";
import { config } from "../src/config/index.js";
import { requireAuth, requireInternalServiceAuth } from "../src/middleware/auth.js";
import { requireWorkspaceMember } from "../src/middleware/workspaceAuth.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { prisma } from "../src/services/prisma.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  issueTokenPair,
  signJwtToken,
  verifyJwtToken,
  computeSessionWindow,
} from "../src/auth/tokens.js";

test("Better Auth - /api/auth/get-session returns null for unauthenticated client", async () => {
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/api/auth/get-session`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data, null);
  } finally {
    server.close();
  }
});

test("requireAuth middleware - returns 401 UNAUTHORIZED when no session exists", async () => {
  const server = app.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/api/users/me`);
    assert.equal(res.status, 401);
    const data = await res.json();
    assert.equal(data.success, false);
    assert.equal(data.error.code, "UNAUTHORIZED");
  } finally {
    server.close();
  }
});

test("requireInternalServiceAuth middleware - rejects requests without service key (403)", async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.get("/test-internal", requireInternalServiceAuth, (req, res) => {
    res.json({ success: true });
  });
  testApp.use(errorHandler);

  const server = testApp.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/test-internal`);
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("requireInternalServiceAuth middleware - allows requests with valid X-Internal-Service-Key", async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.get("/test-internal", requireInternalServiceAuth, (req, res) => {
    res.json({ success: true });
  });
  testApp.use(errorHandler);

  const server = testApp.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/test-internal`, {
      headers: {
        "X-Internal-Service-Key": config.INTERNAL_SERVICE_SECRET,
      },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
  } finally {
    server.close();
  }
});

test("requireWorkspaceMember - returns 400 when workspace ID is missing", async () => {
  const testApp = express();
  testApp.use((req, res, next) => {
    req.user = { id: "test-user-id" };
    next();
  });
  testApp.get("/workspace-test", requireWorkspaceMember(), (req, res) => {
    res.json({ success: true });
  });
  testApp.use(errorHandler);

  const server = testApp.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/workspace-test`);
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.error.code, "MISSING_WORKSPACE_ID");
  } finally {
    server.close();
  }
});

test("requireWorkspaceMember - returns 404 when workspace does not exist", async () => {
  const testApp = express();
  testApp.use((req, res, next) => {
    req.user = { id: "test-user-id" };
    next();
  });
  testApp.get("/workspaces/:workspaceId/test", requireWorkspaceMember(), (req, res) => {
    res.json({ success: true });
  });
  testApp.use(errorHandler);

  const server = testApp.listen(0);
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/workspaces/nonexistent-workspace-id/test`);
    assert.equal(res.status, 404);
    const data = await res.json();
    assert.equal(data.error.code, "WORKSPACE_NOT_FOUND");
  } finally {
    server.close();
  }
});

test("Workspace authorization & RBAC - verifies membership and roles with live database", async () => {
  // Create a temporary test user and workspace in database
  const user = await prisma.user.create({
    data: {
      name: "Phase2 Test User",
      email: `phase2-${Date.now()}@example.com`,
    },
  });

  const workspace = await prisma.workspace.create({
    data: {
      name: "Phase2 Test Workspace",
      description: "Testing workspace RBAC",
      ownerId: user.id,
    },
  });

  const testApp = express();
  testApp.use((req, res, next) => {
    req.user = user;
    next();
  });
  testApp.get(
    "/workspaces/:workspaceId/owner-only",
    requireWorkspaceMember(["OWNER"]),
    (req, res) => {
      res.json({ success: true, role: req.workspaceRole });
    }
  );
  testApp.use(errorHandler);

  const server = testApp.listen(0);
  const port = server.address().port;

  try {
    // 1. Owner access check -> 200
    const res = await fetch(`http://localhost:${port}/workspaces/${workspace.id}/owner-only`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.role, "OWNER");

    // 2. Non-member access check -> 403
    const stranger = await prisma.user.create({
      data: {
        name: "Stranger User",
        email: `stranger-${Date.now()}@example.com`,
      },
    });

    const strangerApp = express();
    strangerApp.use((req, res, next) => {
      req.user = stranger;
      next();
    });
    strangerApp.get(
      "/workspaces/:workspaceId/check",
      requireWorkspaceMember(),
      (req, res) => res.json({ success: true })
    );
    strangerApp.use(errorHandler);

    const strangerServer = strangerApp.listen(0);
    const strangerPort = strangerServer.address().port;

    try {
      const strangerRes = await fetch(
        `http://localhost:${strangerPort}/workspaces/${workspace.id}/check`
      );
      assert.equal(strangerRes.status, 403);
      const strangerData = await strangerRes.json();
      assert.equal(strangerData.error.code, "WORKSPACE_FORBIDDEN");
    } finally {
      strangerServer.close();
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  } finally {
    server.close();
    // Cleanup created workspace and user
    await prisma.workspace.delete({ where: { id: workspace.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
});

test("Access & Refresh tokens - enforces 15m access, 2h idle, and 4h hard session cap", async () => {
  const user = await prisma.user.create({
    data: {
      name: "Token Test User",
      email: `token-test-${Date.now()}@example.com`,
    },
  });

  const now = Date.now();
  const activeSession = await prisma.session.create({
    data: {
      userId: user.id,
      token: `tok_${Date.now()}_${Math.random()}`,
      createdAt: new Date(now - 30 * 60 * 1000), // Created 30m ago
      expiresAt: new Date(now + 90 * 60 * 1000), // 1.5h remaining idle
    },
  });

  const expiredAbsSession = await prisma.session.create({
    data: {
      userId: user.id,
      token: `tok_old_${Date.now()}_${Math.random()}`,
      createdAt: new Date(now - 5 * 60 * 60 * 1000), // Created 5h ago (> 4h max!)
      expiresAt: new Date(now + 60 * 60 * 1000),
    },
  });

  const server = app.listen(0);
  const port = server.address().port;

  try {
    // 1. Token pair issuance & verification
    const pair = issueTokenPair({
      user,
      sessionId: activeSession.id,
      sessionCreatedAt: activeSession.createdAt,
    });
    assert.ok(pair?.accessToken);
    assert.ok(pair?.refreshToken);

    const verifiedAccess = verifyJwtToken(pair.accessToken, "access");
    assert.equal(verifiedAccess.valid, true);
    assert.equal(verifiedAccess.payload.sub, user.id);

    // 2. Access protected route with Bearer access token
    const meRes = await fetch(`http://localhost:${port}/api/users/me`, {
      headers: { Authorization: `Bearer ${pair.accessToken}` },
    });
    assert.equal(meRes.status, 200);

    // 3. Expired access token returns 401 ACCESS_TOKEN_EXPIRED
    const expiredAccess = signJwtToken(
      { type: "access", sub: user.id, sid: activeSession.id, email: user.email },
      -60
    );
    const expiredRes = await fetch(`http://localhost:${port}/api/users/me`, {
      headers: { Cookie: `${ACCESS_COOKIE_NAME}=${expiredAccess.token}` },
    });
    assert.equal(expiredRes.status, 401);
    const expiredBody = await expiredRes.json();
    assert.equal(expiredBody.error.code, "ACCESS_TOKEN_EXPIRED");

    // 4. Refresh endpoint rotates tokens while capping session at 4h from createdAt
    const refreshRes = await fetch(`http://localhost:${port}/api/auth/token/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${REFRESH_COOKIE_NAME}=${pair.refreshToken}`,
      },
    });
    assert.equal(refreshRes.status, 200);
    const refreshData = await refreshRes.json();
    assert.equal(refreshData.success, true);
    assert.equal(refreshData.accessToken, undefined);
    assert.ok(refreshData.accessTokenExpiresAt);
    assert.equal(refreshData.maxSessionLifetimeHours, 4);
    const setCookieHeader = refreshRes.headers.get("set-cookie") || "";
    assert.ok(setCookieHeader.includes(`${ACCESS_COOKIE_NAME}=`));
    assert.ok(setCookieHeader.includes(`${REFRESH_COOKIE_NAME}=`));

    // Replay of the already-rotated refresh token must be rejected and revoke session
    const replayRes = await fetch(`http://localhost:${port}/api/auth/token/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${REFRESH_COOKIE_NAME}=${pair.refreshToken}`,
      },
    });
    assert.equal(replayRes.status, 401);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.error.code, "REFRESH_TOKEN_REPLAY");

    // 5. Session older than 4h cannot be refreshed and is purged
    const oldRefresh = signJwtToken(
      { type: "refresh", sub: user.id, sid: expiredAbsSession.id, jti: "old_jti" },
      3600
    );
    const oldRefreshRes = await fetch(`http://localhost:${port}/api/auth/token/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefresh.token}`,
      },
    });
    assert.equal(oldRefreshRes.status, 401);
    const oldRefreshBody = await oldRefreshRes.json();
    assert.equal(oldRefreshBody.error.code, "SESSION_EXPIRED");

    const deletedCheck = await prisma.session.findUnique({ where: { id: expiredAbsSession.id } });
    assert.equal(deletedCheck, null);

    // 6. computeSessionWindow rejects >= 4 hours
    assert.equal(computeSessionWindow(new Date(now - 4 * 60 * 60 * 1000), now).expired, true);
  } finally {
    server.close();
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
});
