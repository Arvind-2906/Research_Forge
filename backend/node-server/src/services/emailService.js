import crypto from "crypto";
import nodemailer from "nodemailer";
import { config } from "../config/index.js";
import { logger } from "../utils/logger.js";
import { sanitizeSecrets } from "../utils/security.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripHeaderBreaks(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function normalizeEmailAddress(value) {
  if (typeof value !== "string") return "";
  // Reject header injection characters (\r / \n) rather than flattening injected headers into the recipient
  if (/[\r\n]/.test(value)) return "";
  return value.trim();
}

function extractEmailDomain(address) {
  const match = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(String(address || ""));
  return match ? match[1].toLowerCase() : "localhost";
}

function isLocalHostnameUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local")
    );
  } catch {
    return true;
  }
}

function wrapHtmlDocument({ title, bodyHtml }) {
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px;background-color:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:24px;line-height:1.6;">',
    bodyHtml,
    '<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px;">',
    '<p style="margin:0;font-size:12px;color:#6b7280;">Sent by ResearchForge.</p>',
    "</div>",
    "</body>",
    "</html>",
  ].join("\n");
}

class EmailService {
  constructor() {
    this._customTransporter = undefined;
    this._cachedTransporter = null;
  }

  /**
   * Injects a custom nodemailer-compatible transporter (used in automated tests).
   */
  setTransporter(transporter) {
    this._customTransporter = transporter;
  }

  resetTransporter() {
    this._customTransporter = undefined;
    this._cachedTransporter = null;
  }

  isConfigured() {
    if (this._customTransporter) return true;
    const explicitFlag = (config.SMTP_ENABLED || "").trim().toLowerCase();
    if (explicitFlag === "false" || explicitFlag === "0") return false;
    return Boolean(
      config.SMTP_HOST?.trim() &&
        config.SMTP_USER?.trim() &&
        config.SMTP_PASS?.trim()
    );
  }

  _getTransporter() {
    if (this._customTransporter) return this._customTransporter;
    if (!this.isConfigured()) return null;
    if (this._cachedTransporter) return this._cachedTransporter;

    const port = Number(config.SMTP_PORT || 587);
    const secureFlag = (config.SMTP_SECURE || "").trim().toLowerCase();
    const secure = secureFlag ? secureFlag === "true" : port === 465;
    const senderDomain = extractEmailDomain(config.SMTP_FROM || config.SMTP_USER);

    this._cachedTransporter = nodemailer.createTransport({
      name: senderDomain,
      host: config.SMTP_HOST.trim(),
      port,
      secure,
      auth: {
        user: config.SMTP_USER.trim(),
        pass: config.SMTP_PASS,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    return this._cachedTransporter;
  }

  _getFromAddress() {
    const configuredFrom = stripHeaderBreaks(config.SMTP_FROM);
    const smtpUser = stripHeaderBreaks(config.SMTP_USER);
    const candidate = configuredFrom || smtpUser;
    if (!candidate) return "ResearchForge <noreply@researchforge.local>";
    if (/<[^>]+>/.test(candidate)) return candidate;
    return `"ResearchForge" <${candidate}>`;
  }

  _getReplyToAddress() {
    const smtpUser = stripHeaderBreaks(config.SMTP_USER);
    if (smtpUser && !/[\r\n]/.test(smtpUser)) return smtpUser;
    return undefined;
  }

  _getPublicAppUrl(subpath = "") {
    const base = String(config.FRONTEND_URL || "").trim().replace(/\/+$/, "");
    if (!base || isLocalHostnameUrl(base)) return null;
    return `${base}${subpath}`;
  }

  async sendEmail({ to, subject, text, html }) {
    const cleanTo = normalizeEmailAddress(to);
    const cleanSubject = stripHeaderBreaks(subject);

    if (!cleanTo) {
      return { sent: false, skipped: true, reason: "MISSING_RECIPIENT" };
    }

    const transporter = this._getTransporter();
    if (!transporter) {
      logger.info(
        `[EmailService] SMTP not configured; skipped sending '${cleanSubject}' to ${cleanTo}`
      );
      return { sent: false, skipped: true, reason: "SMTP_NOT_CONFIGURED" };
    }

    const fromAddress = this._getFromAddress();
    const senderDomain = extractEmailDomain(fromAddress);
    const replyTo = this._getReplyToAddress();

    try {
      const info = await transporter.sendMail({
        from: fromAddress,
        ...(replyTo ? { replyTo } : {}),
        to: cleanTo,
        subject: cleanSubject,
        messageId: `<${crypto.randomUUID()}@${senderDomain}>`,
        text,
        html,
      });
      logger.info(`[EmailService] Sent '${cleanSubject}' to ${cleanTo}`, {
        messageId: info?.messageId,
      });
      return { sent: true, skipped: false, messageId: info?.messageId || null };
    } catch (error) {
      const safeErr = sanitizeSecrets(
        String(error?.message || "SMTP send error").replace(
          /((?:smtp_?pass(?:word)?|password|secret|token)\s*[:=]\s*)\S+/gi,
          "$1[REDACTED]"
        )
      );
      logger.warn(`[EmailService] Failed sending '${cleanSubject}' to ${cleanTo}: ${safeErr}`);
      return { sent: false, skipped: false, error: safeErr };
    }
  }

  async sendWorkspaceInviteEmail({
    recipientEmail,
    recipientName,
    workspaceName,
    workspaceId,
    role,
    inviterName,
    inviterEmail,
  }) {
    const safeRecipient = escapeHtml(recipientName || recipientEmail);
    const safeWorkspace = escapeHtml(workspaceName || "ResearchForge Workspace");
    const safeRole = escapeHtml(role || "MEMBER");
    const inviterLabel = inviterName || inviterEmail || "A workspace administrator";
    const safeInviter = escapeHtml(inviterLabel);
    const publicAppUrl = this._getPublicAppUrl("/settings");

    const subject = `You were added to "${stripHeaderBreaks(workspaceName || "ResearchForge Workspace")}" on ResearchForge`;
    const text = [
      `Hello ${recipientName || recipientEmail},`,
      "",
      `${inviterLabel} has added you to the workspace "${workspaceName}" with the role ${role || "MEMBER"}.`,
      "",
      publicAppUrl
        ? `Open your workspace settings: ${publicAppUrl}`
        : "Sign in to ResearchForge to open this workspace.",
      workspaceId ? `Workspace ID: ${workspaceId}` : "",
      "",
      "— ResearchForge",
    ]
      .filter(Boolean)
      .join("\n");

    const ctaHtml = publicAppUrl
      ? `<p style="margin:20px 0;"><a href="${escapeHtml(publicAppUrl)}" style="display:inline-block;padding:10px 18px;background:#006972;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Open ResearchForge</a></p>`
      : `<p style="margin:16px 0;">Sign in to your ResearchForge workspace to get started.</p>`;

    const html = wrapHtmlDocument({
      title: subject,
      bodyHtml: `
        <h2 style="margin:0 0 12px;color:#006972;font-size:20px;">Workspace Invitation</h2>
        <p style="margin:0 0 12px;">Hello ${safeRecipient},</p>
        <p style="margin:0 0 12px;"><strong>${safeInviter}</strong> added your registered account to the workspace <strong>${safeWorkspace}</strong> as a <strong>${safeRole}</strong>.</p>
        ${ctaHtml}
        <p style="margin:0;font-size:13px;color:#6b7280;">If this was unexpected, you can review or leave the workspace from Settings.</p>
      `,
    });

    return this.sendEmail({ to: recipientEmail, subject, text, html });
  }

  async sendRegistrationWelcomeEmail({ email, name }) {
    const safeName = escapeHtml(name || email);
    const publicDashboardUrl = this._getPublicAppUrl("/dashboard");

    const subject = "Welcome to ResearchForge — Registration Confirmed";
    const text = [
      `Hello ${name || email},`,
      "",
      "Your ResearchForge account is now active.",
      publicDashboardUrl
        ? `Visit your dashboard: ${publicDashboardUrl}`
        : "You can now sign in to ResearchForge to create workspaces and start research runs.",
      "",
      "— ResearchForge",
    ].join("\n");

    const ctaHtml = publicDashboardUrl
      ? `<p style="margin:20px 0;"><a href="${escapeHtml(publicDashboardUrl)}" style="display:inline-block;padding:10px 18px;background:#006972;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Go to Dashboard</a></p>`
      : `<p style="margin:16px 0;">You can now create workspaces, manage research runs, and collaborate with your team in ResearchForge.</p>`;

    const html = wrapHtmlDocument({
      title: subject,
      bodyHtml: `
        <h2 style="margin:0 0 12px;color:#006972;font-size:20px;">Welcome to ResearchForge</h2>
        <p style="margin:0 0 12px;">Hello ${safeName},</p>
        <p style="margin:0 0 12px;">Your ResearchForge account has been created and is ready to use.</p>
        ${ctaHtml}
      `,
    });

    return this.sendEmail({ to: email, subject, text, html });
  }

  async sendLoginNotificationEmail({ email, name, ipAddress, userAgent, timestamp }) {
    const safeName = escapeHtml(name || email);
    const when = timestamp ? new Date(timestamp).toUTCString() : new Date().toUTCString();
    const cleanIp = ipAddress ? stripHeaderBreaks(ipAddress) : "Not recorded";
    const cleanUa = userAgent ? stripHeaderBreaks(userAgent).slice(0, 140) : "Web browser";
    const publicSettingsUrl = this._getPublicAppUrl("/settings");

    const subject = "ResearchForge Sign-In Notification";
    const text = [
      `Hello ${name || email},`,
      "",
      "You signed in to your ResearchForge account.",
      `Time (UTC): ${when}`,
      `IP Address: ${cleanIp}`,
      `Browser: ${cleanUa}`,
      "",
      publicSettingsUrl
        ? `Manage your account settings: ${publicSettingsUrl}`
        : "If you did not sign in recently, please sign out and reset your password in ResearchForge Settings.",
      "",
      "— ResearchForge",
    ].join("\n");

    const footerNote = publicSettingsUrl
      ? `If this wasn't you, review your sessions in <a href="${escapeHtml(publicSettingsUrl)}" style="color:#006972;">Settings</a>.`
      : "If this wasn't you, please sign out of active sessions and update your password in ResearchForge Settings.";

    const html = wrapHtmlDocument({
      title: subject,
      bodyHtml: `
        <h2 style="margin:0 0 12px;color:#006972;font-size:20px;">Sign-In Confirmation</h2>
        <p style="margin:0 0 12px;">Hello ${safeName},</p>
        <p style="margin:0 0 12px;">A new session was opened on your ResearchForge account:</p>
        <ul style="margin:0 0 16px;padding-left:18px;color:#374151;font-size:14px;">
          <li><strong>Time (UTC):</strong> ${escapeHtml(when)}</li>
          <li><strong>IP Address:</strong> ${escapeHtml(cleanIp)}</li>
          <li><strong>Browser:</strong> ${escapeHtml(cleanUa)}</li>
        </ul>
        <p style="margin:0;font-size:13px;color:#6b7280;">${footerNote}</p>
      `,
    });

    return this.sendEmail({ to: email, subject, text, html });
  }
}

export const emailService = new EmailService();
export { EmailService };
