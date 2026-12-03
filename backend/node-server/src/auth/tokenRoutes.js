import { Router } from "express";
import express from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "./index.js";
import { prisma } from "../services/prisma.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_SECONDS,
  MAX_SESSION_LIFETIME_SECONDS,
  computeSessionWindow,
  issueTokenPair,
  verifyJwtToken,
  parseCookies,
  setAuthTokenCookies,
  clearAuthTokenCookies,
} from "./tokens.js";

const router = Router();
router.use(express.json());

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
  };
}

/**
 * Resolves an active DB session either from Better Auth cookie or rf_refresh_token,
 * strictly enforcing the 2-hour idle window and 4-hour absolute session cap.
 */
async function resolveValidSession(req, res, { allowRefreshToken = true } = {}) {
  const cookies = parseCookies(req.headers.cookie);

  // 1. Check Better Auth session cookie first
  try {
    const baSession = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (baSession?.session && baSession?.user) {
      const dbSession = await prisma.session.findUnique({
        where: { id: baSession.session.id },
        include: { user: true },
      });

      if (dbSession) {
        const nowMs = Date.now();
        const win = computeSessionWindow(dbSession.createdAt, nowMs);
        const idleExpired = new Date(dbSession.expiresAt).getTime() <= nowMs;

        if (win.expired || idleExpired) {
          await prisma.session.delete({ where: { id: dbSession.id } }).catch(() => {});
          clearAuthTokenCookies(res);
          return { expired: true, reason: "SESSION_EXPIRED" };
        }

        return { dbSession, user: dbSession.user, windowInfo: win };
      }
    }
  } catch {
    // Continue to refresh token fallback
  }

  // 2. Fallback to rf_refresh_token (cookie or body)
  if (allowRefreshToken) {
    const rawRefresh = cookies[REFRESH_COOKIE_NAME] || req.body?.refreshToken;
    if (rawRefresh) {
      const verified = verifyJwtToken(rawRefresh, "refresh");
      if (!verified.valid) {
        clearAuthTokenCookies(res);
        return { expired: true, reason: verified.reason || "REFRESH_TOKEN_EXPIRED" };
      }

      const dbSession = await prisma.session.findUnique({
        where: { id: verified.payload.sid },
        include: { user: true },
      });

      if (!dbSession) {
        clearAuthTokenCookies(res);
        return { expired: true, reason: "SESSION_REVOKED" };
      }

      const nowMs = Date.now();
      const win = computeSessionWindow(dbSession.createdAt, nowMs);
      const idleExpired = new Date(dbSession.expiresAt).getTime() <= nowMs;

      if (win.expired || idleExpired) {
        await prisma.session.delete({ where: { id: dbSession.id } }).catch(() => {});
        clearAuthTokenCookies(res);
        return { expired: true, reason: "SESSION_EXPIRED" };
      }

      return { dbSession, user: dbSession.user, windowInfo: win };
    }
  }

  return { expired: false, dbSession: null, user: null };
}

/**
 * POST /api/auth/token/exchange
 * Exchanges an active Better Auth login session for short-lived Access (15m) + bounded Refresh (2h/4h) tokens.
 */
router.post("/exchange", async (req, res, next) => {
  try {
    const result = await resolveValidSession(req, res, { allowRefreshToken: true });
    if (result.expired || !result.dbSession) {
      return res.status(401).json({
        success: false,
        error: {
          code: result.reason || "UNAUTHORIZED",
          message: "Session expired or unavailable. Please sign in again.",
        },
      });
    }

    const tokenPair = issueTokenPair({
      user: result.user,
      sessionId: result.dbSession.id,
      sessionCreatedAt: result.dbSession.createdAt,
    });

    if (!tokenPair) {
      await prisma.session.delete({ where: { id: result.dbSession.id } }).catch(() => {});
      clearAuthTokenCookies(res);
      return res.status(401).json({
        success: false,
        error: {
          code: "SESSION_EXPIRED",
          message: "Maximum session duration (4 hours) reached. Please sign in again.",
        },
      });
    }

    setAuthTokenCookies(res, tokenPair);

    return res.status(200).json({
      success: true,
      user: sanitizeUser(result.user),
      session: {
        id: result.dbSession.id,
        createdAt: result.dbSession.createdAt,
        expiresAt: result.dbSession.expiresAt,
        maxExpiresAt: tokenPair.sessionMaxExpiresAt,
      },
      accessToken: tokenPair.accessToken,
      accessTokenExpiresAt: tokenPair.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokenPair.refreshTokenExpiresAt,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/auth/token/session
 * Returns active session + rotates/refreshes access token if needed within the 2h/4h cap.
 */
router.get("/session", async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const accessCookie = cookies[ACCESS_COOKIE_NAME];

    // Fast path: valid access token already present
    if (accessCookie) {
      const verifiedAccess = verifyJwtToken(accessCookie, "access");
      if (verifiedAccess.valid) {
        const dbSession = await prisma.session.findUnique({
          where: { id: verifiedAccess.payload.sid },
          include: { user: true },
        });
        if (dbSession) {
          const win = computeSessionWindow(dbSession.createdAt);
          if (!win.expired && new Date(dbSession.expiresAt).getTime() > Date.now()) {
            return res.status(200).json({
              user: sanitizeUser(dbSession.user),
              session: {
                id: dbSession.id,
                createdAt: dbSession.createdAt,
                expiresAt: dbSession.expiresAt,
                maxExpiresAt: new Date(win.absMaxMs).toISOString(),
              },
              accessTokenExpiresAt: new Date(verifiedAccess.payload.exp * 1000).toISOString(),
            });
          }
        }
      }
    }

    // Otherwise resolve via Better Auth session or refresh token and issue fresh cookies
    const result = await resolveValidSession(req, res, { allowRefreshToken: true });
    if (!result.dbSession) {
      return res.status(200).json(null);
    }

    const tokenPair = issueTokenPair({
      user: result.user,
      sessionId: result.dbSession.id,
      sessionCreatedAt: result.dbSession.createdAt,
    });

    if (!tokenPair) {
      await prisma.session.delete({ where: { id: result.dbSession.id } }).catch(() => {});
      clearAuthTokenCookies(res);
      return res.status(200).json(null);
    }

    setAuthTokenCookies(res, tokenPair);

    return res.status(200).json({
      user: sanitizeUser(result.user),
      session: {
        id: result.dbSession.id,
        createdAt: result.dbSession.createdAt,
        expiresAt: result.dbSession.expiresAt,
        maxExpiresAt: tokenPair.sessionMaxExpiresAt,
      },
      accessTokenExpiresAt: tokenPair.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokenPair.refreshTokenExpiresAt,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/token/refresh
 * Validates rf_refresh_token, extends idle session up to 2h (strictly capped at 4h from initial login),
 * and rotates both access and refresh tokens.
 */
router.post("/refresh", async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawRefresh = cookies[REFRESH_COOKIE_NAME] || req.body?.refreshToken;

    let dbSession = null;

    if (rawRefresh) {
      const verified = verifyJwtToken(rawRefresh, "refresh");
      if (!verified.valid) {
        clearAuthTokenCookies(res);
        return res.status(401).json({
          success: false,
          error: {
            code: verified.reason || "REFRESH_TOKEN_EXPIRED",
            message: "Refresh token invalid or expired. Please sign in again.",
          },
        });
      }

      dbSession = await prisma.session.findUnique({
        where: { id: verified.payload.sid },
        include: { user: true },
      });
    } else {
      // Allow initial refresh from an unexpired Better Auth session (e.g. legacy session before token mint)
      const fallback = await resolveValidSession(req, res, { allowRefreshToken: false });
      dbSession = fallback.dbSession || null;
    }

    if (!dbSession) {
      clearAuthTokenCookies(res);
      return res.status(401).json({
        success: false,
        error: {
          code: "SESSION_NOT_FOUND",
          message: "Authentication session no longer exists. Please sign in again.",
        },
      });
    }

    const nowMs = Date.now();
    const win = computeSessionWindow(dbSession.createdAt, nowMs);
    const idleExpired = new Date(dbSession.expiresAt).getTime() <= nowMs;

    if (win.expired || idleExpired) {
      await prisma.session.delete({ where: { id: dbSession.id } }).catch(() => {});
      clearAuthTokenCookies(res);
      return res.status(401).json({
        success: false,
        error: {
          code: "SESSION_EXPIRED",
          message: win.expired
            ? "Maximum session duration (4 hours) reached. Please sign in again."
            : "Session idle timeout (2 hours) exceeded. Please sign in again.",
        },
      });
    }

    // Extend idle window by up to 2h, strictly capped at session.createdAt + 4h
    const nextIdleExpiresAt = new Date(
      Math.min(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000, win.absMaxMs)
    );

    const updatedSession = await prisma.session.update({
      where: { id: dbSession.id },
      data: { expiresAt: nextIdleExpiresAt },
    });

    const tokenPair = issueTokenPair({
      user: dbSession.user,
      sessionId: dbSession.id,
      sessionCreatedAt: dbSession.createdAt,
    });

    setAuthTokenCookies(res, tokenPair);

    return res.status(200).json({
      success: true,
      user: sanitizeUser(dbSession.user),
      session: {
        id: updatedSession.id,
        createdAt: updatedSession.createdAt,
        expiresAt: updatedSession.expiresAt,
        maxExpiresAt: tokenPair.sessionMaxExpiresAt,
      },
      accessToken: tokenPair.accessToken,
      accessTokenExpiresAt: tokenPair.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokenPair.refreshTokenExpiresAt,
      maxSessionLifetimeHours: MAX_SESSION_LIFETIME_SECONDS / 3600,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/token/logout
 * Deletes DB session and clears access/refresh/better-auth cookies.
 */
router.post("/logout", async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const accessCookie = cookies[ACCESS_COOKIE_NAME];
    const refreshCookie = cookies[REFRESH_COOKIE_NAME];

    const tokenToInspect = accessCookie || refreshCookie;
    if (tokenToInspect) {
      const verified = verifyJwtToken(tokenToInspect);
      if (verified?.payload?.sid) {
        await prisma.session.delete({ where: { id: verified.payload.sid } }).catch(() => {});
      }
    }

    try {
      await auth.api.signOut({ headers: fromNodeHeaders(req.headers) });
    } catch {
      // Ignore if Better Auth session was already absent
    }

    clearAuthTokenCookies(res);
    return res.status(200).json({ success: true, message: "Signed out and tokens cleared." });
  } catch (error) {
    next(error);
  }
});

export default router;
