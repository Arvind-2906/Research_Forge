/**
 * HTTP Security Headers middleware (Helmet-equivalent baseline protections for Express API).
 */
export function securityHeaders(options = {}) {
  const cspDirective =
    options.contentSecurityPolicy ||
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

  return (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Content-Security-Policy", cspDirective);

    const isHttps =
      req.secure ||
      String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
    if (process.env.NODE_ENV === "production" && isHttps) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains"
      );
    }

    next();
  };
}
