import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "../services/prisma.js";
import { config } from "../config/index.js";

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  secret: config.BETTER_AUTH_SECRET,
  baseURL: config.BETTER_AUTH_URL,
  trustedOrigins: [config.FRONTEND_URL],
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
    skipStateCookieCheck: true,
  },
  advanced: {
    defaultCookieAttributes: {
      sameSite: "lax",
      secure: config.NODE_ENV === "production",
      httpOnly: true,
    },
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

