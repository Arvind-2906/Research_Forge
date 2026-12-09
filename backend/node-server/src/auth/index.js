import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "../services/prisma.js";
import { config, getAllowedOrigins } from "../config/index.js";
import { emailService } from "../services/emailService.js";
import { logger } from "../utils/logger.js";
import { getAuthCookieOptions } from "./tokens.js";

export async function handleUserRegisteredHook(user) {
  if (!user?.email) return { sent: false, skipped: true };
  try {
    return await emailService.sendRegistrationWelcomeEmail({
      email: user.email,
      name: user.name,
    });
  } catch (err) {
    logger.warn(`[Auth] Registration welcome email failed for user=${user?.id}: ${err.message}`);
    return { sent: false, skipped: false, error: err.message };
  }
}

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  secret: config.BETTER_AUTH_SECRET,
  baseURL: config.BETTER_AUTH_URL,
  trustedOrigins: getAllowedOrigins(config),
  socialProviders: {
    github: {
      clientId: config.GITHUB_CLIENT_ID || "",
      clientSecret: config.GITHUB_CLIENT_SECRET || "",
      enabled: Boolean(config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET),
    },
    google: {
      clientId: config.GOOGLE_CLIENT_ID || "",
      clientSecret: config.GOOGLE_CLIENT_SECRET || "",
      enabled: Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET),
    },
  },
  emailAndPassword: {
    enabled: true,
  },
  account: {
    accountLinking: {
      enabled: true,
    },
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          void handleUserRegisteredHook(user);
        },
      },
    },
  },
  advanced: {
    useSecureCookies: getAuthCookieOptions(config).secure,
    defaultCookieAttributes: getAuthCookieOptions(config),
  },
  onAPIError: {
    errorURL: `${config.FRONTEND_URL}/login`,
  },
  session: {
    expiresIn: 60 * 60 * 2, // 2 hours idle lifetime
    updateAge: 60 * 60 * 2, // Do not auto-extend on every request; token refresh handles rotation up to 4h hard cap
    cookieCache: {
      enabled: false, // Enforce immediate revocation and 4-hour hard session cap
    },
  },
});
