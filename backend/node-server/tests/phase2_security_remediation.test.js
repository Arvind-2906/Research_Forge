import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { PassThrough } from "node:stream";

import app from "../src/app.js";
import { auth } from "../src/auth/index.js";
import { config } from "../src/config/index.js";
import { validateOAuthCallbackURL } from "../src/utils/security.js";
import { prisma } from "../src/services/prisma.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  issueTokenPair,
  signJwtToken,
} from "../src/auth/tokens.js";
import { refreshJtiStore } from "../src/auth/refreshJtiStore.js";
import { ReportService } from "../src/services/reportService.js";
import reportRouter from "../src/routes/reportRoutes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { sanitizeMarkdownUrl } from "../../../frontend/src/lib/urlSecurity.js";
import express from "express";

function invokeApp(targetApp, { method = "GET", path: reqPath = "/", headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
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

    targetApp.handle(req, res, (err) => {
      if (err) reject(err);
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
// HIGH-04: Frontend Markdown Link Scheme Sanitization
// ---------------------------------------------------------------------------

test("HIGH-04: sanitizeMarkdownUrl permits only http, https, and mailto and blocks javascript/data/vbscript", () => {
  assert.equal(sanitizeMarkdownUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeMarkdownUrl("  JaVaScRiPt:alert(document.cookie)  "), null);
  assert.equal(sanitizeMarkdownUrl("java\tscript:alert(1)"), null);
  assert.equal(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeMarkdownUrl("vbscript:msgbox(1)"), null);
  assert.equal(sanitizeMarkdownUrl("//evil.example.com/phish"), null);

  assert.equal(sanitizeMarkdownUrl("https://arxiv.org/abs/2401.00001"), "https://arxiv.org/abs/2401.00001");
  assert.equal(sanitizeMarkdownUrl("http://example.com/docs"), "http://example.com/docs");
  assert.equal(sanitizeMarkdownUrl("mailto:team@example.org"), "mailto:team@example.org");
});

// ---------------------------------------------------------------------------
// HIGH-05: OAuth CSRF State Cookie Check Enabled & callbackURL Allowlist
// ---------------------------------------------------------------------------

test("HIGH-05: Better Auth state cookie check enabled and external OAuth callbackURL rejected", async () => {
  assert.notEqual(auth.options?.account?.skipStateCookieCheck, true);

  assert.equal(validateOAuthCallbackURL("https://evil.com/steal", "http://localhost:3000"), null);
  assert.equal(validateOAuthCallbackURL("//evil.com/steal", "http://localhost:3000"), null);
  assert.equal(validateOAuthCallbackURL("javascript:alert(1)", "http://localhost:3000"), null);
  assert.equal(
    validateOAuthCallbackURL("http://localhost:3000/dashboard?tab=1", "http://localhost:3000"),
    "http://localhost:3000/dashboard?tab=1"
  );
  assert.equal(
    validateOAuthCallbackURL("/projects/abc", "http://localhost:3000"),
    "http://localhost:3000/projects/abc"
  );

  const cleanups = [];
  installMethodMock(
    auth.api,
    "signInSocial",
    async ({ body }) =>
      new Response(JSON.stringify({ url: `https://accounts.google.com/o/oauth2/auth?cb=${encodeURIComponent(body.callbackURL)}` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    cleanups
  );

  try {
    const evilRes = await invokeApp(app, {
      path: "/api/auth/oauth/google?callbackURL=https%3A%2F%2Fevil.attacker.com%2Fpwn",
    });
    assert.equal(evilRes.status, 400);
    assert.equal(evilRes.json.error.code, "INVALID_CALLBACK_URL");

    const evilErrCb = await invokeApp(app, {
      path: `/api/auth/oauth/github?callbackURL=${encodeURIComponent(config.FRONTEND_URL + "/dashboard")}&errorCallbackURL=%2F%2Fevil.com`,
    });
    assert.equal(evilErrCb.status, 400);
    assert.equal(evilErrCb.json.error.code, "INVALID_CALLBACK_URL");

    const safeRes = await invokeApp(app, {
      path: "/api/auth/oauth/google?callbackURL=%2Fresearch%2Frun-1",
    });
    assert.equal(safeRes.status, 302);
    assert.ok(String(safeRes.headers.location || "").includes("accounts.google.com"));
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

// ---------------------------------------------------------------------------
// HIGH-06: Single-Use Refresh JTI Rotation, Replay Revocation & Cookie-Only Tokens
// ---------------------------------------------------------------------------

test("HIGH-06: /refresh enforces single-use JTI replay detection, omits accessToken JSON, and blocks body refreshToken", async () => {
  const cleanups = [];
  const sessionState = {
    sess_rot_1: {
      id: "sess_rot_1",
      userId: "user_rot_1",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 7200_000),
      user: {
        id: "user_rot_1",
        name: "Rot User",
        email: "rot@example.com",
        image: null,
        emailVerified: true,
        createdAt: new Date(),
      },
    },
  };

  let deletedSessionId = null;

  installMethodMock(
    prisma.session,
    "findUnique",
    async ({ where }) => sessionState[where.id] || null,
    cleanups
  );
  installMethodMock(
    prisma.session,
    "update",
    async ({ where, data }) => {
      if (sessionState[where.id]) {
        sessionState[where.id] = { ...sessionState[where.id], ...data };
      }
      return sessionState[where.id];
    },
    cleanups
  );
  installMethodMock(
    prisma.session,
    "delete",
    async ({ where }) => {
      deletedSessionId = where.id;
      delete sessionState[where.id];
      return { id: where.id };
    },
    cleanups
  );

  try {
    const pair1 = issueTokenPair({
      user: sessionState.sess_rot_1.user,
      sessionId: "sess_rot_1",
      sessionCreatedAt: sessionState.sess_rot_1.createdAt,
    });

    // 1. Body refreshToken without cookie must be rejected
    const bodyOnlyRes = await invokeApp(app, {
      method: "POST",
      path: "/api/auth/token/refresh",
      body: { refreshToken: pair1.refreshToken },
    });
    assert.equal(bodyOnlyRes.status, 401);
    assert.equal(bodyOnlyRes.json.error.code, "REFRESH_COOKIE_REQUIRED");

    // 2. Valid HttpOnly cookie rotation T1 -> T2 succeeds without returning accessToken in JSON
    const refreshOk = await invokeApp(app, {
      method: "POST",
      path: "/api/auth/token/refresh",
      headers: { Cookie: `${REFRESH_COOKIE_NAME}=${pair1.refreshToken}` },
      body: {},
    });
    assert.equal(refreshOk.status, 200);
    assert.equal(refreshOk.json.success, true);
    assert.equal(refreshOk.json.accessToken, undefined);
    assert.ok(refreshOk.json.accessTokenExpiresAt);

    const setCookies = Array.isArray(refreshOk.headers["set-cookie"])
      ? refreshOk.headers["set-cookie"].join("; ")
      : String(refreshOk.headers["set-cookie"] || "");
    assert.ok(setCookies.includes(`${ACCESS_COOKIE_NAME}=`));
    assert.ok(setCookies.includes(`${REFRESH_COOKIE_NAME}=`));
    assert.ok(setCookies.includes("HttpOnly"));

    // 3. Replaying old token T1 must fail 401 REFRESH_TOKEN_REPLAY and revoke DB session
    const replayRes = await invokeApp(app, {
      method: "POST",
      path: "/api/auth/token/refresh",
      headers: { Cookie: `${REFRESH_COOKIE_NAME}=${pair1.refreshToken}` },
      body: {},
    });
    assert.equal(replayRes.status, 401);
    assert.equal(replayRes.json.error.code, "REFRESH_TOKEN_REPLAY");
    assert.equal(deletedSessionId, "sess_rot_1");
    assert.equal(sessionState.sess_rot_1, undefined);
  } finally {
    refreshJtiStore.clearSession("sess_rot_1");
    while (cleanups.length > 0) cleanups.pop()();
  }
});

// ---------------------------------------------------------------------------
// HIGH-07: Contained Export Paths & Sanitized Content-Disposition in Node
// ---------------------------------------------------------------------------

test("HIGH-07: ReportService rejects storageKey traversal and ReportController sanitizes Content-Disposition", async () => {
  const cleanups = [];
  const sessions = {
    sess_rpt_1: {
      id: "sess_rpt_1",
      userId: "user_rpt_1",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_rpt_1", email: "rpt@example.com" },
    },
  };

  const exportsDir = path.resolve(process.cwd(), "storage/exports");
  fs.mkdirSync(exportsDir, { recursive: true });
  const tempExportFile = path.join(exportsDir, "phase2_valid_test_export.txt");
  fs.writeFileSync(tempExportFile, "safe-report-body", "utf8");
  cleanups.push(() => {
    if (fs.existsSync(tempExportFile)) fs.unlinkSync(tempExportFile);
  });

  const exportRecords = {
    exp_trav: {
      id: "exp_trav",
      format: "MARKDOWN",
      storageKey: "../../.env",
      fileName: "secret.env",
      report: { run: { project: { workspace: { ownerId: "user_rpt_1", members: [] } } } },
    },
    exp_abs: {
      id: "exp_abs",
      format: "MARKDOWN",
      storageKey: "/etc/passwd",
      fileName: "passwd",
      report: { run: { project: { workspace: { ownerId: "user_rpt_1", members: [] } } } },
    },
    exp_ok: {
      id: "exp_ok",
      format: "MARKDOWN",
      storageKey: tempExportFile,
      fileName: 'evil"\r\nX-Injected: true/report.txt',
      report: { run: { project: { workspace: { ownerId: "user_rpt_1", members: [] } } } },
    },
  };

  installMethodMock(
    prisma.session,
    "findUnique",
    async ({ where }) => sessions[where.id] || null,
    cleanups
  );
  installMethodMock(
    prisma.reportExport,
    "findUnique",
    async ({ where }) => exportRecords[where.id] || null,
    cleanups
  );

  const reportApp = express();
  reportApp.use(express.json());
  reportApp.use("/api/reports", reportRouter);
  reportApp.use(errorHandler);

  const token = signJwtToken({ sub: "user_rpt_1", sid: "sess_rpt_1", type: "access" }, 900).token;

  try {
    const travRes = await invokeApp(reportApp, {
      path: "/api/reports/exports/exp_trav/download",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(travRes.status, 403);
    assert.equal(travRes.json.error.code, "EXPORT_PATH_FORBIDDEN");

    const absRes = await invokeApp(reportApp, {
      path: "/api/reports/exports/exp_abs/download",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(absRes.status, 403);
    assert.equal(absRes.json.error.code, "EXPORT_PATH_FORBIDDEN");

    // Verify sanitized download filename directly through service + controller
    const okDownload = await ReportService.downloadExport("exp_ok", "user_rpt_1");
    assert.equal(okDownload.filePath, fs.realpathSync(tempExportFile));
    assert.ok(!okDownload.fileName.includes("\r"));
    assert.ok(!okDownload.fileName.includes("\n"));
    assert.ok(!okDownload.fileName.includes('"'));
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});
