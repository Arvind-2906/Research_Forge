import { sanitizeMarkdownUrl } from "./urlSecurity.js";

/**
 * Computes 1-2 character display initials from a user's name or email.
 */
export function getUserInitials(user) {
  if (!user) return "U";
  if (typeof user.initials === "string" && user.initials.trim()) {
    return user.initials.trim().slice(0, 2).toUpperCase();
  }

  const rawName = typeof user.name === "string" ? user.name.trim() : "";
  if (rawName) {
    const honorifics = new Set(["dr", "dr.", "mr", "mr.", "ms", "ms.", "mrs", "mrs.", "prof", "prof."]);
    let parts = rawName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2 && honorifics.has(parts[0].toLowerCase())) {
      parts = parts.slice(1);
    }
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    const single = parts[0].replace(/[^A-Za-z0-9]/g, "");
    if (single.length >= 2) {
      return single.slice(0, 2).toUpperCase();
    }
    if (single.length === 1) {
      return single.toUpperCase();
    }
  }

  const rawEmail = typeof user.email === "string" ? user.email.trim() : "";
  if (rawEmail) {
    const localPart = rawEmail.split("@")[0] || "";
    const emailTokens = localPart.split(/[._-]+/).filter(Boolean);
    if (emailTokens.length >= 2) {
      return `${emailTokens[0][0]}${emailTokens[1][0]}`.toUpperCase();
    }
    const cleaned = localPart.replace(/[^A-Za-z0-9]/g, "");
    if (cleaned.length >= 2) {
      return cleaned.slice(0, 2).toUpperCase();
    }
    if (cleaned.length === 1) {
      return cleaned.toUpperCase();
    }
  }

  return "U";
}

/**
 * Returns a sanitized http/https avatar image URL if available, otherwise null.
 */
export function getSafeUserAvatarUrl(user) {
  if (!user?.image || typeof user.image !== "string") return null;
  const safe = sanitizeMarkdownUrl(user.image);
  if (!safe || safe === "#") return null;
  return safe.startsWith("http://") || safe.startsWith("https://") ? safe : null;
}

const AVATAR_BG_PALETTE = [
  "#006972",
  "#1e3a5f",
  "#4c1d95",
  "#7c2d12",
  "#065f46",
  "#374151",
  "#831843",
  "#1d4ed8",
];

/**
 * Returns a deterministic background hex color for a user's initials badge.
 */
export function getUserAvatarColor(user) {
  const seed = String(user?.email || user?.id || user?.name || "user").toLowerCase();
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_BG_PALETTE[hash % AVATAR_BG_PALETTE.length];
}

export function formatUserRoleLabel(user, currentWorkspace) {
  const raw = user?.role || currentWorkspace?.currentUserRole || "";
  if (!raw) return "Member";
  const normalized = String(raw).trim();
  if (normalized.includes(" ")) return normalized;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1).toLowerCase();
}
