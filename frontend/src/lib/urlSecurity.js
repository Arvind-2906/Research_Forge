const ALLOWED_MARKDOWN_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Validates Markdown link href values and permits only http:, https:, or mailto:.
 * Returns the normalized safe URL string, or null for dangerous/invalid schemes.
 */
export function sanitizeMarkdownUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    return null;
  }

  // Strip invisible ASCII control chars and leading/trailing whitespace before parsing
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned || cleaned.startsWith("//")) {
    return null;
  }

  try {
    const parsed = new URL(cleaned);
    if (!ALLOWED_MARKDOWN_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
