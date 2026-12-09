import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { config, getAllowedOrigins } from "./config/index.js";
import { logger } from "./utils/logger.js";
import { auth } from "./auth/index.js";
import tokenRouter from "./auth/tokenRoutes.js";
import { clearAuthTokenCookies } from "./auth/tokens.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { generalLimiter, authLimiter } from "./middleware/rateLimiter.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { validateOAuthCallbackURL } from "./utils/security.js";

// Routes
import healthRouter from "./routes/health.js";
import userRouter from "./routes/userRoutes.js";
import workspaceRouter from "./routes/workspaceRoutes.js";
import projectRouter from "./routes/projectRoutes.js";
import researchRouter from "./routes/researchRoutes.js";
import planRouter from "./routes/planRoutes.js";
import reportRouter from "./routes/reportRoutes.js";
import documentRouter from "./routes/documentRoutes.js";
import memoryRouter from "./routes/memoryRoutes.js";
import knowledgeGraphRouter from "./routes/knowledgeGraphRoutes.js";
import analyticsRouter from "./routes/analyticsRoutes.js";
import mcpRouter from "./routes/mcpRoutes.js";

const app = express();
app.disable("x-powered-by");

// Configure trust proxy explicitly based on deployment topology (never trust spoofed XFF blindly).
// Defaults to 1 hop behind reverse proxies (e.g. Render) when running in production or HTTPS public URLs.
const isHttpsDeployment =
  config.NODE_ENV !== "test" &&
  config.BETTER_AUTH_URL.startsWith("https://");
const rawTrustProxy =
  config.TRUST_PROXY !== undefined && config.TRUST_PROXY !== ""
    ? config.TRUST_PROXY
    : config.NODE_ENV === "production" || isHttpsDeployment
  ? "1"
  : "";
if (rawTrustProxy === "true") {
  app.set("trust proxy", 1);
} else if (rawTrustProxy && !Number.isNaN(Number(rawTrustProxy))) {
  app.set("trust proxy", Number(rawTrustProxy));
} else {
  app.set("trust proxy", false);
}

app.set("json replacer", (_key, value) => (typeof value === "bigint" ? Number(value) : value));

// HTTP Security Headers (Helmet-equivalent baseline protections)
app.use(securityHeaders());

// CORS configuration
const allowedOrigins = getAllowedOrigins(config);
app.use(
  cors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
  })
);

// Better Auth API routes (must be mounted before express.json body parser)
app.use("/api/auth", authLimiter);

// Short-lived Access Token & bounded Refresh Token lifecycle routes
app.use("/api/auth/token", tokenRouter);

// Clear custom access/refresh cookies on Better Auth sign-out
app.post("/api/auth/sign-out", (req, res, next) => {
  clearAuthTokenCookies(res);
  next();
});

// Direct OAuth redirect initiator (GET /api/auth/oauth/:provider)
app.get("/api/auth/oauth/:provider", async (req, res, next) => {
  try {
    const { provider } = req.params;
    if (provider !== "google" && provider !== "github") {
      return res.status(400).json({ error: `Unsupported OAuth provider: ${provider}` });
    }
    const callbackURL = validateOAuthCallbackURL(
      req.query.callbackURL,
      config.FRONTEND_URL,
      "/dashboard"
    );
    const errorCallbackURL = validateOAuthCallbackURL(
      req.query.errorCallbackURL,
      config.FRONTEND_URL,
      "/login"
    );
    if (!callbackURL || !errorCallbackURL) {
      return res.status(400).json({
        success: false,
        error: {
          code: "INVALID_CALLBACK_URL",
          message: "OAuth callback URL must belong to the trusted frontend origin.",
        },
      });
    }
    const response = await auth.api.signInSocial({
      body: {
        provider,
        callbackURL,
        errorCallbackURL,
      },
      asResponse: true,
    });

    // Forward any Set-Cookie headers from Better Auth to Express
    const cookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie");
    if (cookies) {
      res.setHeader("set-cookie", cookies);
    }

    const data = await response.json();
    if (data?.url) {
      return res.redirect(data.url);
    }
    return res.status(400).json({ error: `Failed to initiate ${provider} authentication` });
  } catch (err) {
    logger.error(`[Auth] OAuth redirect error for ${req.params?.provider}:`, err);
    next(err);
  }
});

app.all("/api/auth/*", toNodeHandler(auth));

// Body parsing
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Request logging middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    logger.info(`[HTTP] ${req.method} ${req.originalUrl} ${res.statusCode} (${duration}ms)`);
  });
  next();
});

// Root & health routes
app.use(healthRouter);
app.use("/api", healthRouter);

// Apply rate limiting to API routes
app.use("/api", generalLimiter);

// Domain API routes
app.use("/api/users", userRouter);
app.use("/api/workspaces", workspaceRouter);
app.use("/api/projects", projectRouter);
app.use("/api/research", researchRouter);
app.use("/api/plans", planRouter);
app.use("/api/reports", reportRouter);
app.use("/api/documents", documentRouter);
app.use("/api/memory", memoryRouter);
app.use("/api/knowledge-graph", knowledgeGraphRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/mcp", mcpRouter);

// Centralized error handling
app.use(errorHandler);

export default app;
