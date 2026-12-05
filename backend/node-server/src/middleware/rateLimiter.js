import Redis from "ioredis";
import { AppError } from "./errorHandler.js";
import { logger } from "../utils/logger.js";

let sharedRedisClient = null;
let redisWarnedOnce = false;

/**
 * Lazily initializes an optional shared ioredis client when REDIS_URL is configured
 * outside unit tests. Fails safe to in-memory limiting if Redis is unreachable.
 */
export function getRateLimitRedisClient() {
  if (sharedRedisClient) return sharedRedisClient;
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl || process.env.NODE_ENV === "test") {
    return null;
  }

  try {
    sharedRedisClient = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 250, 1000)),
    });
    sharedRedisClient.on("error", (err) => {
      if (!redisWarnedOnce) {
        redisWarnedOnce = true;
        logger.warn(`[RateLimiter] Redis unavailable, using local fallback: ${err.message}`);
      }
    });
    sharedRedisClient.connect().catch(() => {});
  } catch (err) {
    logger.warn(`[RateLimiter] Redis initialization skipped: ${err.message}`);
    sharedRedisClient = null;
  }
  return sharedRedisClient;
}

/**
 * Extracts a trusted client IP using Express's `trust proxy`-derived `req.ip`,
 * avoiding blind trust of spoofable X-Forwarded-For headers.
 */
export function getTrustedClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function setRateLimitHeaders(res, max, countAfterHit, windowMs, resetSeconds) {
  const remaining = Math.max(0, max - countAfterHit);
  const safeReset = resetSeconds > 0 ? resetSeconds : Math.ceil(windowMs / 1000);
  res.setHeader("RateLimit-Limit", max);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", safeReset);
  return safeReset;
}

/**
 * Creates a sliding-window (local) / fixed-window (Redis-backed) rate limiting middleware.
 */
export function createRateLimiter(options = {}) {
  const windowMs = options.windowMs || 60 * 1000;
  const max = options.max || 100;
  const message = options.message || "Too many requests, please try again later.";
  const prefix = options.prefix || "rf:rl";
  const keyGenerator =
    options.keyGenerator || ((req) => req.user?.id || getTrustedClientIp(req));
  const redisProvider =
    options.redisClient !== undefined
      ? () => options.redisClient
      : getRateLimitRedisClient;

  // In-memory store: Map<key, number[]>
  const hitStore = new Map();

  // Periodic cleanup of stale buckets every 5 minutes
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of hitStore.entries()) {
      const active = timestamps.filter((t) => now - t < windowMs);
      if (active.length === 0) {
        hitStore.delete(key);
      } else {
        hitStore.set(key, active);
      }
    }
  }, 5 * 60 * 1000);
  cleanupInterval.unref?.();

  const applyInMemoryLimit = (key, res, next) => {
    const now = Date.now();
    const timestamps = hitStore.get(key) || [];
    const activeHits = timestamps.filter((t) => now - t < windowMs);
    const resetSeconds = Math.ceil((windowMs - (now - (activeHits[0] || now))) / 1000);

    if (activeHits.length >= max) {
      const safeReset = setRateLimitHeaders(res, max, max, windowMs, resetSeconds);
      res.setHeader("Retry-After", safeReset);
      return next(new AppError(message, 429, "TOO_MANY_REQUESTS", { retryAfter: safeReset }));
    }

    activeHits.push(now);
    hitStore.set(key, activeHits);
    setRateLimitHeaders(res, max, activeHits.length, windowMs, resetSeconds);
    return next();
  };

  return (req, res, next) => {
    if (process.env.NODE_ENV === "test" && !req.headers["x-test-rate-limit"]) {
      return next();
    }

    const rawKey = String(keyGenerator(req) || "anonymous");
    const redisClient = typeof redisProvider === "function" ? redisProvider() : redisProvider;

const ATOMIC_RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

    if (redisClient && redisClient.status === "ready") {
      const redisKey = `${prefix}:${rawKey}`;
      const handleRedisCounts = (count, ttlMs) => {
        const resetSeconds = Math.ceil(Math.max(1, ttlMs) / 1000);
        if (count > max) {
          const safeReset = setRateLimitHeaders(res, max, max, windowMs, resetSeconds);
          res.setHeader("Retry-After", safeReset);
          return next(new AppError(message, 429, "TOO_MANY_REQUESTS", { retryAfter: safeReset }));
        }
        setRateLimitHeaders(res, max, count, windowMs, resetSeconds);
        return next();
      };

      if (typeof redisClient.eval === "function") {
        redisClient
          .eval(ATOMIC_RATE_LIMIT_LUA, 1, redisKey, windowMs)
          .then((result) => {
            const count = Number(result?.[0] || 0);
            const ttlMs = Number(result?.[1] || windowMs);
            return handleRedisCounts(count, ttlMs);
          })
          .catch(() => applyInMemoryLimit(rawKey, res, next));
        return;
      }

      redisClient
        .multi()
        .incr(redisKey)
        .pttl(redisKey)
        .exec()
        .then(async (results) => {
          const count = Number(results?.[0]?.[1] || 0);
          let ttlMs = Number(results?.[1]?.[1] || -1);
          if (count === 1 || ttlMs < 0) {
            await redisClient.pexpire(redisKey, windowMs);
            ttlMs = windowMs;
          }
          return handleRedisCounts(count, ttlMs);
        })
        .catch(() => applyInMemoryLimit(rawKey, res, next));
      return;
    }

    return applyInMemoryLimit(rawKey, res, next);
  };
}

export const generalLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 150,
  prefix: "rf:rl:general",
  keyGenerator: (req) => getTrustedClientIp(req),
  message: "Too many API requests. Please slow down.",
});

export const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  prefix: "rf:rl:auth",
  keyGenerator: (req) => getTrustedClientIp(req),
  message: "Too many authentication requests. Please try again later.",
});

export const researchLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  prefix: "rf:rl:research",
  keyGenerator: (req) => req.user?.id || getTrustedClientIp(req),
  message: "Too many high-cost research or AI requests initiated. Please wait before trying again.",
});
