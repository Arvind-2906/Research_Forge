import crypto from "crypto";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth/index.js";
import {
  ACCESS_COOKIE_NAME,
  computeSessionWindow,
  parseCookies,
  verifyJwtToken,
  clearAuthTokenCookies,
} from "../auth/tokens.js";
import { prisma } from "../services/prisma.js";
import { config } from "../config/index.js";
import { AppError } from "./errorHandler.js";

/**
 * Resolves authenticated user & session from Access Token (Bearer or HttpOnly cookie)
 * or falls back to Better Auth session while enforcing the 4-hour absolute lifetime cap.
 */
async function authenticateRequest(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const accessToken = bearerToken || cookies[ACCESS_COOKIE_NAME];

  // 1. Strict Access Token validation when token is present
  if (accessToken) {
    const verified = verifyJwtToken(accessToken, "access");
    if (!verified.valid) {
      const code =
        verified.reason === "SESSION_EXPIRED" ? "SESSION_EXPIRED" : "ACCESS_TOKEN_EXPIRED";
      return { error: new AppError("Access token expired or invalid", 401, code) };
    }

    const dbSession = await prisma.session.findUnique({
      where: { id: verified.payload.sid },
      include: { user: true },
    });

    if (!dbSession || !dbSession.user) {
      if (res) clearAuthTokenCookies(res);
      return { error: new AppError("Session revoked or not found", 401, "SESSION_REVOKED") };
    }

    const nowMs = Date.now();
    const win = computeSessionWindow(dbSession.createdAt, nowMs);
    if (win.expired || new Date(dbSession.expiresAt).getTime() <= nowMs) {
      await prisma.session.delete({ where: { id: dbSession.id } }).catch(() => {});
      if (res) clearAuthTokenCookies(res);
      return { error: new AppError("Login session expired. Please sign in again.", 401, "SESSION_EXPIRED") };
    }

    return { user: dbSession.user, session: dbSession };
  }

  // 2. Fallback to Better Auth session (e.g. immediately after OAuth login or legacy requests)
  const baSession = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!baSession || !baSession.user || !baSession.session) {
    return { error: new AppError("Authentication required to access this resource", 401, "UNAUTHORIZED") };
  }

  const nowMs = Date.now();
  const win = computeSessionWindow(baSession.session.createdAt, nowMs);
  const idleExpired = new Date(baSession.session.expiresAt).getTime() <= nowMs;

  if (win.expired || idleExpired) {
    await prisma.session.delete({ where: { id: baSession.session.id } }).catch(() => {});
    if (res) clearAuthTokenCookies(res);
    return { error: new AppError("Login session expired. Please sign in again.", 401, "SESSION_EXPIRED") };
  }

  return { user: baSession.user, session: baSession.session };
}

/**
 * Middleware: Requires a valid authenticated session / access token.
 * Populates req.user and req.session on success.
 */
export async function requireAuth(req, res, next) {
  try {
    const authResult = await authenticateRequest(req, res);
    if (authResult.error) {
      return next(authResult.error);
    }

    req.user = authResult.user;
    req.session = authResult.session;
    next();
  } catch (error) {
    next(
      new AppError("Failed to validate authentication session", 401, "INVALID_SESSION")
    );
  }
}

/**
 * Middleware: Optional authentication. Attaches user/session if present, proceeds otherwise.
 */
export async function optionalAuth(req, res, next) {
  try {
    const authResult = await authenticateRequest(req, null);
    if (!authResult.error && authResult.user) {
      req.user = authResult.user;
      req.session = authResult.session;
    } else {
      req.user = null;
      req.session = null;
    }
    next();
  } catch {
    req.user = null;
    req.session = null;
    next();
  }
}

function constantTimeSecretEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  if (!provided || !expected) {
    return false;
  }
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Middleware: Requires internal service authentication key (Node <-> Python AI engine).
 */
export function requireInternalServiceAuth(req, res, next) {
  const headerKey = req.headers["x-internal-service-key"];
  const rawAuth = req.headers.authorization;
  const bearerKey =
    typeof rawAuth === "string" && rawAuth.startsWith("Bearer ")
      ? rawAuth.slice(7).trim()
      : null;

  const serviceKey = typeof headerKey === "string" ? headerKey.trim() : bearerKey;
  const nextSecret = config.INTERNAL_SERVICE_SECRET_NEXT?.trim() || "";

  let isAuthorized = constantTimeSecretEqual(serviceKey, config.INTERNAL_SERVICE_SECRET);
  if (!isAuthorized && nextSecret) {
    isAuthorized = constantTimeSecretEqual(serviceKey, nextSecret);
  }

  if (!isAuthorized) {
    return next(
      new AppError("Invalid or missing internal service credentials", 403, "FORBIDDEN")
    );
  }

  next();
}

