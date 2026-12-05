import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import express from "express";

import workspaceRouter from "../src/routes/workspaceRoutes.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { prisma } from "../src/services/prisma.js";
import { signJwtToken } from "../src/auth/tokens.js";
import { addMemberSchema, updateMemberRoleSchema } from "../src/validators/workspaceValidator.js";
import { ResearchService } from "../src/services/researchService.js";
import { ProjectService } from "../src/services/projectService.js";
import { ReportService } from "../src/services/reportService.js";
import { DocumentService } from "../src/services/documentService.js";
import { KnowledgeGraphService } from "../src/services/knowledgeGraphService.js";
import { PlanService } from "../src/services/planService.js";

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
      rawBody = Buffer.from(JSON.stringify(body), "utf8");
      normalizedHeaders["content-type"] = "application/json";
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

test("WorkspaceRole schemas accept OWNER, ADMIN, MEMBER, and VIEWER and reject unknown roles", () => {
  for (const role of ["OWNER", "ADMIN", "MEMBER", "VIEWER"]) {
    assert.equal(addMemberSchema.parse({ email: "a@b.com", role }).role, role);
    assert.equal(updateMemberRoleSchema.parse({ role }).role, role);
  }
  assert.throws(() => addMemberSchema.parse({ email: "a@b.com", role: "SUPERADMIN" }));
  assert.throws(() => updateMemberRoleSchema.parse({ role: "GUEST" }));
});

test("Workspace members API supports assigning VIEWER, updating roles, removing members, and protecting OWNER", async () => {
  const cleanups = [];
  const sessions = {
    sess_owner: {
      id: "sess_owner",
      userId: "user_owner",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_owner", email: "owner@example.com", name: "Owner" },
    },
    sess_admin: {
      id: "sess_admin",
      userId: "user_admin",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user_admin", email: "admin@example.com", name: "Admin" },
    },
  };

  const usersByEmail = {
    "viewer@example.com": { id: "user_viewer", email: "viewer@example.com", name: "Viewer User", image: null },
  };

  const wsData = {
    id: "ws_1",
    ownerId: "user_owner",
    createdAt: new Date(),
    owner: { id: "user_owner", email: "owner@example.com", name: "Owner", image: null },
  };

  const memberRows = [
    {
      id: "mem_admin",
      workspaceId: "ws_1",
      userId: "user_admin",
      role: "ADMIN",
      joinedAt: new Date(),
      user: { id: "user_admin", email: "admin@example.com", name: "Admin", image: null },
    },
  ];

  installMethodMock(prisma.session, "findUnique", async ({ where }) => sessions[where.id] || null, cleanups);
  installMethodMock(
    prisma.workspace,
    "findUnique",
    async ({ where, include }) => {
      if (where.id !== "ws_1") return null;
      const targetUserId = include?.members?.where?.userId;
      const members = targetUserId ? memberRows.filter((m) => m.userId === targetUserId) : [];
      return { ...wsData, members };
    },
    cleanups
  );
  installMethodMock(prisma.user, "findUnique", async ({ where }) => usersByEmail[where.email] || null, cleanups);
  installMethodMock(prisma.workspaceMember, "findMany", async () => [...memberRows], cleanups);
  installMethodMock(
    prisma.workspaceMember,
    "findUnique",
    async ({ where }) => {
      if (where.id) {
        const found = memberRows.find((m) => m.id === where.id);
        return found ? { ...found, workspace: wsData } : null;
      }
      if (where.workspaceId_userId) {
        return (
          memberRows.find(
            (m) =>
              m.workspaceId === where.workspaceId_userId.workspaceId &&
              m.userId === where.workspaceId_userId.userId
          ) || null
        );
      }
      return null;
    },
    cleanups
  );
  installMethodMock(
    prisma.workspaceMember,
    "create",
    async ({ data }) => {
      const created = {
        id: "mem_viewer",
        ...data,
        joinedAt: new Date(),
        user: usersByEmail["viewer@example.com"],
      };
      memberRows.push(created);
      return created;
    },
    cleanups
  );
  installMethodMock(
    prisma.workspaceMember,
    "update",
    async ({ where, data }) => {
      const target = memberRows.find((m) => m.id === where.id);
      target.role = data.role;
      return target;
    },
    cleanups
  );
  installMethodMock(
    prisma.workspaceMember,
    "delete",
    async ({ where }) => {
      const idx = memberRows.findIndex((m) => m.id === where.id);
      const [removed] = memberRows.splice(idx, 1);
      return removed;
    },
    cleanups
  );

  const testApp = express();
  testApp.use(express.json());
  testApp.use("/api/workspaces", workspaceRouter);
  testApp.use(errorHandler);

  const ownerToken = signJwtToken({ sub: "user_owner", sid: "sess_owner", type: "access" }, 900).token;
  const adminToken = signJwtToken({ sub: "user_admin", sid: "sess_admin", type: "access" }, 900).token;

  try {
    // 1. List includes Primary Owner + members
    const listRes = await invokeApp(testApp, {
      path: "/api/workspaces/ws_1/members",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.data.length, 2);
    assert.equal(listRes.json.data[0].role, "OWNER");

    // 2. ADMIN cannot assign OWNER role
    const adminAssignOwner = await invokeApp(testApp, {
      method: "POST",
      path: "/api/workspaces/ws_1/members",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { email: "viewer@example.com", role: "OWNER" },
    });
    assert.equal(adminAssignOwner.status, 403);
    assert.equal(adminAssignOwner.json.error.code, "OWNER_ONLY");

    // 3. ADMIN assigns VIEWER role cleanly
    const addViewer = await invokeApp(testApp, {
      method: "POST",
      path: "/api/workspaces/ws_1/members",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { email: "viewer@example.com", role: "VIEWER" },
    });
    assert.equal(addViewer.status, 201);
    assert.equal(addViewer.json.data.role, "VIEWER");

    // 4. Role update VIEWER -> MEMBER succeeds
    const promoteRes = await invokeApp(testApp, {
      method: "PATCH",
      path: "/api/workspaces/ws_1/members/mem_viewer",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { role: "MEMBER" },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.json.data.role, "MEMBER");

    // 5. Remove member succeeds
    const delRes = await invokeApp(testApp, {
      method: "DELETE",
      path: "/api/workspaces/ws_1/members/mem_viewer",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(delRes.status, 200);
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});

test("Assigned VIEWER role is strictly read-only across all workspace write mutations", async () => {
  const cleanups = [];
  const viewerWs = {
    id: "ws_v",
    ownerId: "owner_1",
    members: [{ userId: "viewer_1", role: "VIEWER" }],
  };

  installMethodMock(prisma.workspace, "findUnique", async () => viewerWs, cleanups);
  installMethodMock(prisma.researchProject, "findUnique", async () => ({ id: "proj_1", workspace: viewerWs }), cleanups);
  installMethodMock(
    prisma.researchRun,
    "findUnique",
    async () => ({ id: "run_1", requestedById: "owner_1", project: { workspace: viewerWs } }),
    cleanups
  );
  installMethodMock(
    prisma.researchReport,
    "findFirst",
    async () => ({ id: "rep_1", run: { project: { workspace: viewerWs } } }),
    cleanups
  );
  installMethodMock(
    prisma.researchPlan,
    "findUnique",
    async () => ({ id: "plan_1", status: "DRAFT", run: { project: { workspace: viewerWs } } }),
    cleanups
  );

  try {
    for (const op of [
      () => ProjectService.createProject("viewer_1", { workspaceId: "ws_v", title: "New Proj" }),
      () => ResearchService.createRun("viewer_1", { projectId: "proj_1", question: "Test?" }),
      () => ResearchService.startRun("run_1", "viewer_1"),
      () => ReportService.updateReport("rep_1", "viewer_1", { title: "Tampered" }),
      () => DocumentService.uploadAndIngest("viewer_1", { workspaceId: "ws_v", fileName: "a.txt", contentText: "hi" }),
      () => KnowledgeGraphService.createNode("viewer_1", { workspaceId: "ws_v", name: "N" }),
      () => PlanService.approvePlan("plan_1", "viewer_1"),
    ]) {
      await assert.rejects(op, (err) => err.statusCode === 403 && err.code === "INSUFFICIENT_ROLE");
    }
  } finally {
    while (cleanups.length > 0) cleanups.pop()();
  }
});
