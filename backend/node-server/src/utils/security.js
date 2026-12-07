import net from "net";
import dns from "dns/promises";
import { URL } from "url";

/**
 * Normalizes IP literals (strips IPv6 brackets) and extracts embedded IPv4 from ::ffff: mapped forms.
 */
function normalizeIpCandidate(rawIp) {
  let ip = String(rawIp || "").trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  return ip;
}

function extractMappedIPv4(ip) {
  if (!ip.startsWith("::ffff:")) return null;
  const tail = ip.slice(7);
  if (net.isIPv4(tail)) return tail;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

/**
 * Checks whether an IP address belongs to a private, loopback, or link-local range.
 */
export function isPrivateOrLoopbackIP(rawIp) {
  const ip = normalizeIpCandidate(rawIp);
  if (!net.isIP(ip)) return false;

  const mappedV4 = extractMappedIPv4(ip);
  if (mappedV4) {
    return isPrivateOrLoopbackIP(mappedV4);
  }

  // IPv4 Loopback (127.0.0.0/8) & "This host" (0.0.0.0/8)
  if (ip.startsWith("127.") || ip.startsWith("0.")) return true;

  // IPv4 Private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) & CGNAT (100.64.0.0/10)
  if (ip.startsWith("10.")) return true;
  if (ip.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;

  // IPv4 Link-Local (169.254.0.0/16) & Broadcast
  if (ip.startsWith("169.254.")) return true;
  if (ip === "255.255.255.255") return true;

  // IPv6 Loopback (::1), Unspecified (::), Unique Local (fc00::/7), Link-Local (fe80::/10)
  if (ip === "::1" || ip === "::") return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true;
  }

  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "169.254.169.254",
  "instance-data",
]);

/**
 * Validates a target URL against SSRF attacks (synchronous structural & literal IP check).
 */
export function isSafeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;

  try {
    const parsed = new URL(rawUrl.trim());
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "http:" && protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;

    const hostname = normalizeIpCandidate(parsed.hostname);
    if (!hostname || BLOCKED_HOSTNAMES.has(hostname)) return false;

    if (isPrivateOrLoopbackIP(hostname)) return false;

    // Reject localhost-like internal suffixes
    if (
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".arpa")
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Performs structural SSRF validation plus fail-closed DNS resolution verification.
 */
export async function assertSafeResolvedUrl(rawUrl) {
  if (!isSafeUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const hostname = normalizeIpCandidate(parsed.hostname);
    if (net.isIP(hostname)) {
      return !isPrivateOrLoopbackIP(hostname);
    }
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => rec.address && !isPrivateOrLoopbackIP(rec.address));
  } catch {
    return false;
  }
}

const SENSITIVE_KEYS = new Set([
  "password",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
  "cookie",
  "bearer",
  "access_token",
  "refresh_token",
  "internal_service_secret",
  "smtp_pass",
  "smtp_password",
]);

/**
 * Recursively sanitizes sensitive credential keys from objects or strings
 */
export function sanitizeSecrets(data, depth = 0) {
  if (depth > 6 || data == null) return data;

  if (typeof data === "string") {
    // Scrub URL credentials: postgresql://user:password@host
    let scrubbed = data.replace(
      /(:\/\/[^:]+:)[^@]+(@)/g,
      "$1[REDACTED_PASSWORD]$2"
    );
    // Scrub bearer tokens
    scrubbed = scrubbed.replace(
      /(bearer\s+)[a-zA-Z0-9_\-\.+/=]{8,}/gi,
      "$1[REDACTED_TOKEN]"
    );
    return scrubbed;
  }

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeSecrets(item, depth + 1));
  }

  if (typeof data === "object") {
    const cleaned = {};
    for (const [key, val] of Object.entries(data)) {
      const lowerKey = key.toLowerCase();
      if (
        SENSITIVE_KEYS.has(lowerKey) ||
        lowerKey.includes("secret") ||
        lowerKey.includes("password") ||
        lowerKey.includes("token") ||
        lowerKey.includes("apikey") ||
        lowerKey.includes("api_key")
      ) {
        cleaned[key] = "[REDACTED]";
      } else {
        cleaned[key] = sanitizeSecrets(val, depth + 1);
      }
    }
    return cleaned;
  }

  return data;
}

/**
 * Validates an OAuth callback URL against an explicit frontend origin allowlist.
 * Permits relative app paths (starting with single `/`) or exact same-origin URLs only.
 */
export function validateOAuthCallbackURL(rawUrl, allowedOrigin, defaultPath = "/dashboard") {
  let base;
  try {
    base = new URL(allowedOrigin);
  } catch {
    return null;
  }

  if (rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === "") {
    return new URL(defaultPath, base).toString();
  }

  if (typeof rawUrl !== "string") {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (/[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return null;
  }

  // Allow safe relative paths within the frontend origin (reject `//evil.com`)
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      return null;
    }
    try {
      const resolved = new URL(trimmed, base);
      return resolved.origin === base.origin ? resolved.toString() : null;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "http:" && protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.origin !== base.origin) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
