import test from "node:test";
import assert from "node:assert/strict";

import { prisma } from "../src/services/prisma.js";
import { emailService, EmailService } from "../src/services/emailService.js";
import { WorkspaceService } from "../src/services/workspaceService.js";
import { auth, handleUserRegisteredHook } from "../src/auth/index.js";
import { sanitizeSecrets } from "../src/utils/security.js";

test("EmailService escapes HTML, strips header CR/LF, handles unconfigured/failing SMTP, and redacts smtp_pass", async () => {
  const unconfigured = new EmailService();
  // Ensure unconfigured instance without transporter skips cleanly when SMTP env absent
  if (!unconfigured.isConfigured()) {
    const skipped = await unconfigured.sendEmail({
      to: "user@example.com",
      subject: "Test",
      text: "Hello",
    });
    assert.equal(skipped.sent, false);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, "SMTP_NOT_CONFIGURED");
  }

  const sentMessages = [];
  const svc = new EmailService();
  svc.setTransporter({
    async sendMail(msg) {
      sentMessages.push(msg);
      return { messageId: "<msg-1@test>" };
    },
  });

  const crlfRes = await svc.sendWorkspaceInviteEmail({
    recipientEmail: "alice@example.com\r\nBcc: evil@attacker.tld",
    recipientName: "Alice",
    workspaceName: "AI Lab",
    workspaceId: "ws_123",
    role: "MEMBER",
    inviterName: "Bob",
  });
  assert.equal(crlfRes.sent, false);
  assert.equal(crlfRes.skipped, true);

  const res = await svc.sendWorkspaceInviteEmail({
    recipientEmail: "alice@example.com",
    recipientName: "<script>alert(1)</script>Alice",
    workspaceName: "AI Lab\r\nX-Header: injected",
    workspaceId: "ws_123",
    role: "MEMBER",
    inviterName: "<b>Bob</b>",
  });

  assert.equal(res.sent, true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].subject.includes("\r"), false);
  assert.equal(sentMessages[0].subject.includes("\n"), false);
  assert.equal(sentMessages[0].html.includes("<script>"), false);
  assert.equal(sentMessages[0].html.includes("&lt;script&gt;"), true);

  // Delivery error is caught gracefully and scrubs credentials from error string
  svc.setTransporter({
    async sendMail() {
      throw new Error("SMTP auth error smtp_pass=superSecretMailPw");
    },
  });
  const failRes = await svc.sendEmail({
    to: "alice@example.com",
    subject: "Alert",
    text: "Body",
  });
  assert.equal(failRes.sent, false);
  assert.equal(failRes.skipped, false);
  assert.equal(failRes.error.includes("superSecretMailPw"), false);

  const redacted = sanitizeSecrets({ smtp_pass: "secret123", safe: "ok" });
  assert.equal(redacted.smtp_pass, "[REDACTED]");
  assert.equal(redacted.safe, "ok");
});

test("WorkspaceService.addMember allows ONLY registered users and emails added registered user", async () => {
  const sent = [];
  emailService.setTransporter({
    async sendMail(msg) {
      sent.push(msg);
      return { messageId: "<ws-invite-1@test>" };
    },
  });

  const origWorkspaceFindUnique = prisma.workspace.findUnique;
  const origUserFindFirst = prisma.user.findFirst;
  const origUserFindUnique = prisma.user.findUnique;
  const origMemberFindUnique = prisma.workspaceMember.findUnique;
  const origMemberCreate = prisma.workspaceMember.create;

  try {
    prisma.workspace.findUnique = async () => ({
      id: "ws_1",
      name: "Quantum Lab",
      ownerId: "owner_1",
      members: [],
    });

    // 1. Unregistered email rejected with 404 USER_NOT_FOUND and zero emails sent
    prisma.user.findFirst = async () => null;
    await assert.rejects(
      () => WorkspaceService.addMember("ws_1", "owner_1", { email: "nobody@unregistered.com", role: "MEMBER" }),
      (err) => err.statusCode === 404 && err.code === "USER_NOT_FOUND"
    );
    assert.equal(sent.length, 0);

    // 2. Unregistered userId rejected with 404 USER_NOT_FOUND
    prisma.user.findUnique = async () => null;
    await assert.rejects(
      () => WorkspaceService.addMember("ws_1", "owner_1", { userId: "usr_missing", role: "MEMBER" }),
      (err) => err.statusCode === 404 && err.code === "USER_NOT_FOUND"
    );
    assert.equal(sent.length, 0);

    // 3. Registered user succeeds and receives workspace invite email
    prisma.user.findFirst = async ({ where }) => {
      assert.equal(where.email.equals, "reg.user@example.com");
      assert.equal(where.email.mode, "insensitive");
      return { id: "usr_reg_1", name: "Registered User", email: "reg.user@example.com" };
    };
    prisma.user.findUnique = async () => ({
      id: "owner_1",
      name: "Workspace Owner",
      email: "owner@example.com",
    });
    prisma.workspaceMember.findUnique = async () => null;
    prisma.workspaceMember.create = async ({ data }) => ({
      id: "mem_new_1",
      ...data,
      user: {
        id: "usr_reg_1",
        name: "Registered User",
        email: "reg.user@example.com",
        image: null,
      },
    });

    const added = await WorkspaceService.addMember("ws_1", "owner_1", {
      email: "  Reg.User@Example.com  ",
      role: "MEMBER",
    });
    assert.equal(added.userId, "usr_reg_1");
    assert.equal(added.emailNotification?.sent, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "reg.user@example.com");
    assert.ok(sent[0].subject.includes("Quantum Lab"));
    assert.ok(sent[0].text.includes("MEMBER"));
    assert.ok(sent[0].text.includes("Workspace Owner"));
  } finally {
    emailService.resetTransporter();
    prisma.workspace.findUnique = origWorkspaceFindUnique;
    prisma.user.findFirst = origUserFindFirst;
    prisma.user.findUnique = origUserFindUnique;
    prisma.workspaceMember.findUnique = origMemberFindUnique;
    prisma.workspaceMember.create = origMemberCreate;
  }
});

test("Auth lifecycle sends Welcome email on first-time registration and does NOT hook session logins", async () => {
  const sent = [];
  emailService.setTransporter({
    async sendMail(msg) {
      sent.push(msg);
      return { messageId: "<auth-mail@test>" };
    },
  });

  try {
    // 1. Newly registered user gets Welcome email
    const regUser = {
      id: "usr_fresh_1",
      email: "fresh@example.com",
      name: "Fresh Researcher",
      createdAt: new Date(),
    };
    const regRes = await handleUserRegisteredHook(regUser);
    assert.equal(regRes.sent, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "fresh@example.com");
    assert.ok(sent[0].subject.includes("Welcome to ResearchForge"));

    // 2. Better Auth options do not configure session.create.after login emails
    assert.equal(auth.options?.databaseHooks?.session, undefined);
  } finally {
    emailService.resetTransporter();
  }
});
