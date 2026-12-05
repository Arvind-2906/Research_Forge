import crypto from "crypto";
import { getRateLimitRedisClient } from "../middleware/rateLimiter.js";

const DEFAULT_ENTRY_TTL_MS = 4 * 60 * 60 * 1000; // Matches 4-hour hard session ceiling
const REDIS_KEY_PREFIX = "rf:jti";

const REGISTER_ACTIVE_LUA = `
local activeKey = KEYS[1]
local consumedKey = KEYS[2]
local nextHash = ARGV[1]
local ttlSec = tonumber(ARGV[2])
local prev = redis.call('GET', activeKey)
if prev and prev ~= false and prev ~= nextHash then
  redis.call('SADD', consumedKey, prev)
end
redis.call('SET', activeKey, nextHash, 'EX', ttlSec)
if redis.call('EXISTS', consumedKey) == 1 then
  redis.call('EXPIRE', consumedKey, ttlSec)
end
return 1
`;

const CONSUME_JTI_LUA = `
local activeKey = KEYS[1]
local consumedKey = KEYS[2]
local presentedHash = ARGV[1]
local ttlSec = tonumber(ARGV[2])
if redis.call('SISMEMBER', consumedKey, presentedHash) == 1 then
  return {0, 'REFRESH_TOKEN_REPLAY', 1}
end
local active = redis.call('GET', activeKey)
if active and active ~= false and active ~= presentedHash then
  return {0, 'REFRESH_TOKEN_REPLAY', 1}
end
redis.call('DEL', activeKey)
redis.call('SADD', consumedKey, presentedHash)
redis.call('EXPIRE', consumedKey, ttlSec)
return {1, 'OK', 0}
`;

/**
 * Tracks hashed refresh-token JTIs per session using Redis (when available)
 * with atomic Lua transitions, falling back to an in-process Map in test/offline mode.
 */
class RefreshJtiStore {
  constructor() {
    // Map<sessionId, { activeHash: string | null, consumed: Set<string>, expiresAtMs: number }>
    this.sessions = new Map();
    this._customRedisClient = undefined;
  }

  setRedisClient(client) {
    this._customRedisClient = client;
  }

  _getRedisClient() {
    const client =
      this._customRedisClient !== undefined
        ? this._customRedisClient
        : getRateLimitRedisClient();
    if (!client) return null;
    if (client.status && client.status !== "ready") return null;
    return client;
  }

  _keys(sessionId) {
    return [
      `${REDIS_KEY_PREFIX}:active:${sessionId}`,
      `${REDIS_KEY_PREFIX}:consumed:${sessionId}`,
    ];
  }

  hashJti(jti) {
    return crypto.createHash("sha256").update(String(jti)).digest("hex");
  }

  _pruneExpired(nowMs = Date.now()) {
    for (const [sid, entry] of this.sessions.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.sessions.delete(sid);
      }
    }
  }

  _registerActiveLocal(sessionId, nextHash, ttlMs) {
    const nowMs = Date.now();
    this._pruneExpired(nowMs);

    const existing = this.sessions.get(sessionId);
    if (!existing) {
      this.sessions.set(sessionId, {
        activeHash: nextHash,
        consumed: new Set(),
        expiresAtMs: nowMs + ttlMs,
      });
      return;
    }

    if (existing.activeHash && existing.activeHash !== nextHash) {
      existing.consumed.add(existing.activeHash);
    }
    existing.activeHash = nextHash;
    existing.expiresAtMs = Math.max(existing.expiresAtMs, nowMs + ttlMs);
  }

  /**
   * Synchronously registers active JTI in-memory and schedules Redis persistence when ready.
   */
  registerActive(sessionId, jti, ttlMs = DEFAULT_ENTRY_TTL_MS) {
    if (!sessionId || !jti) return;
    const nextHash = this.hashJti(jti);
    this._registerActiveLocal(sessionId, nextHash, ttlMs);

    const redis = this._getRedisClient();
    if (redis) {
      const ttlSec = Math.max(60, Math.ceil(ttlMs / 1000));
      const [activeKey, consumedKey] = this._keys(sessionId);
      redis
        .eval(REGISTER_ACTIVE_LUA, 2, activeKey, consumedKey, nextHash, String(ttlSec))
        .catch(() => {});
    }
  }

  /**
   * Async version awaiting Redis persistence when Redis is connected.
   */
  async registerActiveAsync(sessionId, jti, ttlMs = DEFAULT_ENTRY_TTL_MS) {
    if (!sessionId || !jti) return;
    const nextHash = this.hashJti(jti);
    this._registerActiveLocal(sessionId, nextHash, ttlMs);

    const redis = this._getRedisClient();
    if (redis) {
      const ttlSec = Math.max(60, Math.ceil(ttlMs / 1000));
      const [activeKey, consumedKey] = this._keys(sessionId);
      await redis.eval(
        REGISTER_ACTIVE_LUA,
        2,
        activeKey,
        consumedKey,
        nextHash,
        String(ttlSec)
      );
    }
  }

  isValidForSession(sessionId, jti) {
    if (!sessionId || !jti) {
      return { valid: false, reason: "INVALID_REFRESH_TOKEN", replay: false };
    }
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return { valid: true };
    }
    const presentedHash = this.hashJti(jti);
    if (entry.consumed.has(presentedHash)) {
      return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
    }
    if (entry.activeHash && entry.activeHash !== presentedHash) {
      return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
    }
    return { valid: true };
  }

  async isValidForSessionAsync(sessionId, jti) {
    if (!sessionId || !jti) {
      return { valid: false, reason: "INVALID_REFRESH_TOKEN", replay: false };
    }

    const presentedHash = this.hashJti(jti);
    const redis = this._getRedisClient();
    if (redis) {
      const [activeKey, consumedKey] = this._keys(sessionId);
      const [isConsumed, activeHash] = await Promise.all([
        redis.sismember(consumedKey, presentedHash),
        redis.get(activeKey),
      ]);
      if (Number(isConsumed) === 1) {
        return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
      }
      if (activeHash && activeHash !== presentedHash) {
        return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
      }
      return { valid: true };
    }

    return this.isValidForSession(sessionId, jti);
  }

  consume(sessionId, jti, ttlMs = DEFAULT_ENTRY_TTL_MS) {
    if (!sessionId || !jti) {
      return { valid: false, reason: "INVALID_REFRESH_TOKEN", replay: false };
    }
    const nowMs = Date.now();
    this._pruneExpired(nowMs);

    const presentedHash = this.hashJti(jti);
    const entry = this.sessions.get(sessionId);

    if (!entry) {
      this.sessions.set(sessionId, {
        activeHash: null,
        consumed: new Set([presentedHash]),
        expiresAtMs: nowMs + ttlMs,
      });
      return { valid: true };
    }

    if (entry.consumed.has(presentedHash)) {
      return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
    }

    if (entry.activeHash && entry.activeHash !== presentedHash) {
      return { valid: false, reason: "REFRESH_TOKEN_REPLAY", replay: true };
    }

    entry.consumed.add(presentedHash);
    entry.activeHash = null;
    return { valid: true };
  }

  async consumeAsync(sessionId, jti, ttlMs = DEFAULT_ENTRY_TTL_MS) {
    if (!sessionId || !jti) {
      return { valid: false, reason: "INVALID_REFRESH_TOKEN", replay: false };
    }

    const redis = this._getRedisClient();
    if (redis) {
      const presentedHash = this.hashJti(jti);
      const ttlSec = Math.max(60, Math.ceil(ttlMs / 1000));
      const [activeKey, consumedKey] = this._keys(sessionId);
      const res = await redis.eval(
        CONSUME_JTI_LUA,
        2,
        activeKey,
        consumedKey,
        presentedHash,
        String(ttlSec)
      );
      const ok = Number(res?.[0]) === 1;
      if (!ok) {
        return {
          valid: false,
          reason: String(res?.[1] || "REFRESH_TOKEN_REPLAY"),
          replay: Number(res?.[2]) === 1,
        };
      }
      // Keep local process cache synchronized when present
      const entry = this.sessions.get(sessionId);
      if (entry) {
        entry.consumed.add(presentedHash);
        entry.activeHash = null;
      }
      return { valid: true };
    }

    return this.consume(sessionId, jti, ttlMs);
  }

  clearSession(sessionId) {
    if (sessionId) {
      this.sessions.delete(sessionId);
      const redis = this._getRedisClient();
      if (redis) {
        const [activeKey, consumedKey] = this._keys(sessionId);
        redis.del(activeKey, consumedKey).catch(() => {});
      }
    }
  }

  async clearSessionAsync(sessionId) {
    if (!sessionId) return;
    this.sessions.delete(sessionId);
    const redis = this._getRedisClient();
    if (redis) {
      const [activeKey, consumedKey] = this._keys(sessionId);
      await redis.del(activeKey, consumedKey);
    }
  }
}

export const refreshJtiStore = new RefreshJtiStore();
