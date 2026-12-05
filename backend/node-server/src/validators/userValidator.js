import { z } from "zod";

const safeHttpUrlSchema = z
  .string()
  .url("Image must be a valid URL")
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "Image URL must use http or https protocol");

export const updateUserProfileSchema = z.object({
  name: z.string().min(1, "Name cannot be empty").max(100).optional(),
  image: safeHttpUrlSchema.optional().nullable(),
});

export const updateUserPreferencesSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).optional(),
  emailNotifications: z.boolean().optional(),
  defaultResearchDepth: z.enum(["shallow", "standard", "deep"]).optional(),
  defaultSearchEngine: z.enum(["tavily", "exa", "all"]).optional(),
  autoApprovePlans: z.boolean().optional(),
  customPreferences: z.record(z.any()).optional(),
});

