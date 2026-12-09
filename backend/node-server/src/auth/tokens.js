import crypto from "crypto";
import { config } from "../config/index.js";
import { refreshJtiStore } from "./refreshJtiStore.js";

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_SECONDS = 2 * 60 * 60; // 2 hours idle window
export const MAX_SESSION_LIFETIME_SECONDS = 4 * 60 * 60; // 4 hours absolute cap

export const ACCESS_COOKIE_NAME = "rf_access_token";
export const REFRESH_COOKIE_NAME = "rf_refresh_token";

function toBase64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  return buf.toString("base64url");
}

function fromBase64Url(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

function signHmac(data) {
  return crypto
    .createHmac("sha256", config.BETTER_AUTH_SECRET)
    .update(data)
    .digest("base64url");
}

/**
 * Computes remaining lifetime bounds from initial login timestamp.
 */
export function computeSessionWindow(sessionCreatedAt, nowMs = Date.now()) {
  const createdMs = new Date(sessionCreatedAt || nowMs).getTime();
  const absMaxMs = createdMs + MAX_SESSION_LIFETIME_SECONDS * 1000;
  const remainingTotalMs = absMaxMs - nowMs;

  if (remainingTotalMs <= 0) {
    return {
      expired: true,
      absMaxMs,
      remainingTotalSeconds: 0,
      accessExpiresAtMs: nowMs,
      refreshExpiresAtMs: nowMs,
    };
  }

  const accessExpiresAtMs = Math.min(nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000, absMaxMs);
  const refreshExpiresAtMs = Math.min(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000, absMaxMs);

  return {
    expired: false,
    absMaxMs,
    remainingTotalSeconds: Math.floor(remainingTotalMs / 1000),
    accessExpiresAtMs,
    refreshExpiresAtMs,
  };
}

/**
 * Signs an HS256 JWT token with explicit expiration and session ceiling.
 */
export function signJwtToken(payload, ttlSeconds, absMaxMs = null) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  let expSeconds = nowSeconds + ttlSeconds;
  if (absMaxMs !== null) {
    const absMaxSeconds = Math.floor(absMaxMs / 1000);
    expSeconds = Math.min(expSeconds, absMaxSeconds);
  }

  const header = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = toBase64Url(
    JSON.stringify({
      ...payload,
      iat: nowSeconds,
      exp: expSeconds,
      ...(absMaxMs !== null ? { absExp: Math.floor(absMaxMs / 1000) } : {}),
    })
  );

  const signature = signHmac(`${header}.${body}`);
  return {
    token: `${header}.${body}.${signature}`,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
  };
}

/**
 * Verifies an HS256 JWT token, checking signature, expiration, absolute cap, and token type.
 */
export function verifyJwtToken(token, expectedType = null) {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "MISSING_TOKEN" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }

  const [headerB64, bodyB64, sigB64] = parts;
  const expectedSig = signHmac(`${headerB64}.${bodyB64}`);

  const actualBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    actualBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(bodyB64));
  } catch {
    return { valid: false, reason: "INVALID_PAYLOAD" };
  }

  if (expectedType && payload.type !== expectedType) {
    return { valid: false, reason: "INVALID_TOKEN_TYPE" };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.absExp === "number" && nowSeconds >= payload.absExp) {
    return { valid: false, reason: "SESSION_EXPIRED", payload };
  }
  if (typeof payload.exp !== "number" || nowSeconds >= payload.exp) {
    return { valid: false, reason: "TOKEN_EXPIRED", payload };
  }

  return { valid: true, payload };
}

/**
 * Issues a short-lived access token (15m) + bounded refresh token (2h idle, 4h max).
 */
export function issueTokenPair({ user, sessionId, sessionCreatedAt }) {
  const windowInfo = computeSessionWindow(sessionCreatedAt);
  if (windowInfo.expired) {
    return null;
  }

  const access = signJwtToken(
    {
      type: "access",
      sub: user.id,
      sid: sessionId,
      email: user.email,
      name: user.name,
    },
    ACCESS_TOKEN_TTL_SECONDS,
    windowInfo.absMaxMs
  );

  const refreshJti = crypto.randomUUID();
  const refresh = signJwtToken(
    {
      type: "refresh",
      sub: user.id,
      sid: sessionId,
      jti: refreshJti,
    },
    REFRESH_TOKEN_TTL_SECONDS,
    windowInfo.absMaxMs
  );

  refreshJtiStore.registerActive(
    sessionId,
    refreshJti,
    Math.max(60_000, windowInfo.remainingTotalSeconds * 1000)
  );

  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt,
    refreshToken: refresh.token,
    refreshTokenExpiresAt: refresh.expiresAt,
    sessionMaxExpiresAt: new Date(windowInfo.absMaxMs).toISOString(),
    remainingSeconds: windowInfo.remainingTotalSeconds,
  };
}

/**
 * Async variant of issueTokenPair that awaits Redis JTI persistence when available.
 */
export async function issueTokenPairAsync({ user, sessionId, sessionCreatedAt }) {
  const windowInfo = computeSessionWindow(sessionCreatedAt);
  if (windowInfo.expired) {
    return null;
  }

  const access = signJwtToken(
    {
      type: "access",
      sub: user.id,
      sid: sessionId,
      email: user.email,
      name: user.name,
    },
    ACCESS_TOKEN_TTL_SECONDS,
    windowInfo.absMaxMs
  );

  const refreshJti = crypto.randomUUID();
  const refresh = signJwtToken(
    {
      type: "refresh",
      sub: user.id,
      sid: sessionId,
      jti: refreshJti,
    },
    REFRESH_TOKEN_TTL_SECONDS,
    windowInfo.absMaxMs
  );

  await refreshJtiStore.registerActiveAsync(
    sessionId,
    refreshJti,
    Math.max(60_000, windowInfo.remainingTotalSeconds * 1000)
  );

  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt,
    refreshToken: refresh.token,
    refreshTokenExpiresAt: refresh.expiresAt,
    sessionMaxExpiresAt: new Date(windowInfo.absMaxMs).toISOString(),
    remainingSeconds: windowInfo.remainingTotalSeconds,
  };
}

/**
 * Parses Cookie header string into key-value dictionary.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return cookies;

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

/**
 * Computes cookie attributes (`sameSite`, `secure`, optional `domain`) from config.
 * Automatically enables `SameSite=None; Secure` in production when frontend and backend
 * run on different HTTPS origins (e.g. Vercel + Render) unless explicitly overridden.
 */
export function getAuthCookieOptions(cfg = config) {
  const isProd = cfg.NODE_ENV === "production";
  let sameSite = cfg.COOKIE_SAME_SITE;

  if (!sameSite) {
    let crossOriginHttps = false;
      if (cfg.NODE_ENV !== "test") {
        try {
          const frontendUrl = new URL(cfg.FRONTEND_URL);
          const backendUrl = new URL(cfg.BETTER_AUTH_URL);
          crossOriginHttps =
            frontendUrl.protocol === "https:" &&
            backendUrl.protocol === "https:" &&
            frontendUrl.origin !== backendUrl.origin;
        } catch {
          crossOriginHttps = false;
        }
      }
      sameSite = crossOriginHttps ? "none" : "lax";
    }

    let secure = isProd || sameSite === "none";
    if (cfg.COOKIE_SECURE === "true") secure = true;
    if (cfg.COOKIE_SECURE === "false" && sameSite !== "none") secure = false;

    const opts = {
      httpOnly: true,
      sameSite,
      secure,
    };
    if (cfg.COOKIE_DOMAIN && cfg.COOKIE_DOMAIN.trim()) {
      opts.domain = cfg.COOKIE_DOMAIN.trim();
    }
    return opts;
  }

  /**
   * Sets HttpOnly access and refresh token cookies on Express response.
   * Note: Access cookie uses the session's remaining maxAge so expired JWTs are still
   * delivered to the server, allowing requireAuth to return 401 ACCESS_TOKEN_EXPIRED
   * and trigger clean refresh rotation instead of silently falling back.
   */
  export function setAuthTokenCookies(res, tokenPair) {
    const cookieAttrs = getAuthCookieOptions();
    const maxSeconds = Math.max(60, tokenPair.remainingSeconds || MAX_SESSION_LIFETIME_SECONDS);
    const refreshSeconds = Math.min(REFRESH_TOKEN_TTL_SECONDS, maxSeconds);

    res.cookie(ACCESS_COOKIE_NAME, tokenPair.accessToken, {
      ...cookieAttrs,
      path: "/",
      maxAge: maxSeconds * 1000,
    });

    res.cookie(REFRESH_COOKIE_NAME, tokenPair.refreshToken, {
      ...cookieAttrs,
      path: "/api/auth",
      maxAge: refreshSeconds * 1000,
    });
  }

  /**
   * Clears all ResearchForge and Better Auth cookies.
   */
  export function clearAuthTokenCookies(res) {
    const baseOpts = getAuthCookieOptions();

    res.clearCookie(ACCESS_COOKIE_NAME, { ...baseOpts, path: "/" });
    res.clearCookie(REFRESH_COOKIE_NAME, { ...baseOpts, path: "/api/auth" });
    res.clearCookie("better-auth.session_token", { ...baseOpts, path: "/" });
    res.clearCookie("__Secure-better-auth.session_token", { ...baseOpts, path: "/" });
  }
