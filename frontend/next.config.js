/** @type {import('next').NextConfig} */
function resolveApiOrigin() {
  const raw = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
  try {
    return new URL(raw).origin;
  } catch {
    return "http://localhost:5000";
  }
}

const isProduction = process.env.NODE_ENV === "production";
const apiOrigin = resolveApiOrigin();
const scriptSrc = isProduction
  ? "'self' 'unsafe-inline'"
  : "'self' 'unsafe-inline' 'unsafe-eval'";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src ${scriptSrc}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  `connect-src 'self' ${apiOrigin}${!isProduction ? " http://localhost:5000 http://127.0.0.1:5000" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  `form-action 'self' ${apiOrigin} https://accounts.google.com https://github.com`,
  "object-src 'none'",
].join("; ");

const securityHeadersList = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

if (isProduction && apiOrigin.startsWith("https://")) {
  securityHeadersList.push({
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  });
}

const nextConfig = {
  ...(process.env.DOCKER_BUILD === "true" ? { output: "standalone" } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeadersList,
      },
    ];
  },
};

module.exports = nextConfig;
