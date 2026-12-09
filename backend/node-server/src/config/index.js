import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const MIN_INTERNAL_SECRET_LENGTH = 32;

const envSchema = z.object({
  PORT: z.coerce.number().default(5000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  ALLOWED_ORIGINS: z.string().optional(),
  AI_ENGINE_URL: z.string().default("http://localhost:8000"),
  BETTER_AUTH_SECRET: z.string().min(1, "BETTER_AUTH_SECRET is required"),
  BETTER_AUTH_URL: z.string().default("http://localhost:5000"),
  TRUST_PROXY: z.string().optional(),
  COOKIE_SAME_SITE: z.enum(["lax", "none", "strict"]).optional(),
  COOKIE_SECURE: z.string().optional(),
  COOKIE_DOMAIN: z.string().optional(),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  INTERNAL_SERVICE_SECRET: z
    .string({ required_error: "INTERNAL_SERVICE_SECRET is required" })
    .min(
      MIN_INTERNAL_SECRET_LENGTH,
      `INTERNAL_SERVICE_SECRET must be at least ${MIN_INTERNAL_SECRET_LENGTH} characters`
    ),
  INTERNAL_SERVICE_SECRET_NEXT: z
    .string()
    .min(
      MIN_INTERNAL_SECRET_LENGTH,
      `INTERNAL_SERVICE_SECRET_NEXT must be at least ${MIN_INTERNAL_SECRET_LENGTH} characters when set`
    )
    .optional()
    .or(z.literal("")),
  SMTP_ENABLED: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
});

export function validateEnv(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);

  if (!parsed.success) {
    console.error("[Config] Invalid environment configuration:", parsed.error.format());
    throw new Error("Invalid environment configuration");
  }

  return {
    ...parsed.data,
    FRONTEND_URL: parsed.data.FRONTEND_URL.trim().replace(/\/+$/, ""),
    AI_ENGINE_URL: parsed.data.AI_ENGINE_URL.trim().replace(/\/+$/, ""),
    BETTER_AUTH_URL: parsed.data.BETTER_AUTH_URL.trim().replace(/\/+$/, ""),
  };
}

export function getAllowedOrigins(cfg = config) {
  const origins = [cfg.FRONTEND_URL];
  if (cfg.ALLOWED_ORIGINS) {
    for (const entry of cfg.ALLOWED_ORIGINS.split(",")) {
      const normalized = entry.trim().replace(/\/+$/, "");
      if (normalized) {
        origins.push(normalized);
      }
    }
  }
  return Array.from(new Set(origins.map((o) => String(o || "").trim().replace(/\/+$/, "")).filter(Boolean)));
}

export const config = validateEnv(process.env);

