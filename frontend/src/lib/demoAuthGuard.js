/**
 * Controls whether local demo authentication is permitted.
 * Strictly disabled in production builds (`NODE_ENV === "production"`).
 */
export function isDemoAuthEnabled(
  nodeEnv = process.env.NODE_ENV,
  enableFlag = process.env.NEXT_PUBLIC_ENABLE_DEMO_AUTH
) {
  return nodeEnv !== "production" && enableFlag === "true";
}

/**
 * Validates locally cached demo session metadata only when demo auth is enabled.
 * Production builds always ignore localStorage demo flags.
 */
export function resolveLocalDemoSession(
  localUser,
  localMeta,
  nodeEnv = process.env.NODE_ENV,
  nowMs = Date.now(),
  enableFlag = process.env.NEXT_PUBLIC_ENABLE_DEMO_AUTH
) {
  if (!isDemoAuthEnabled(nodeEnv, enableFlag)) {
    return null;
  }

  if (localMeta?.isDemo && localUser?.id === "usr_lead_01") {
    const maxMs = new Date(localMeta.maxExpiresAt || 0).getTime();
    if (maxMs > nowMs) {
      return { user: localUser, session: localMeta };
    }
  }

  return null;
}
