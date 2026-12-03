import { z } from "zod";

export const createRunSchema = z
  .object({
    projectId: z.string().optional(),
    workspaceId: z.string().optional(),
    documentIds: z.array(z.string()).optional(),
    question: z.string().optional(),
    query: z.string().optional(),
    title: z.string().optional(),
    configuration: z
      .object({
        researchDepth: z
          .enum(["quick", "shallow", "standard", "deep", "comprehensive"])
          .default("standard"),
        searchEngines: z.array(z.string()).default(["tavily", "exa"]),
        autoApprovePlan: z.boolean().default(false),
        maxIterations: z.number().int().min(1).max(10).default(2),
      })
      .passthrough()
      .default({}),
  })
  .transform((data) => {
    const question =
      data.question?.trim() ||
      data.query?.trim() ||
      data.title?.trim() ||
      "Autonomous Research Investigation";

    // Normalize researchDepth for downstream engines if needed
    let depth = data.configuration?.researchDepth || "standard";
    if (depth === "quick") depth = "shallow";
    if (depth === "comprehensive") depth = "deep";

    return {
      ...data,
      question,
      configuration: {
        ...data.configuration,
        researchDepth: depth,
        displayDepth: data.configuration?.researchDepth || depth,
      },
    };
  });

