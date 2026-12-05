import { z } from "zod";

export const ALLOWED_GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "qwen/qwen3-32b",
];

export const ALLOWED_EMBEDDING_MODELS = ["BAAI/bge-small-en-v1.5"];

const modelRoutingSchema = z
  .object({
    verifierModel: z.enum(ALLOWED_GROQ_MODELS).optional(),
    ingestionModel: z.enum(ALLOWED_GROQ_MODELS).optional(),
    synthesizerModel: z.enum(ALLOWED_GROQ_MODELS).optional(),
    embeddingModel: z.enum(ALLOWED_EMBEDDING_MODELS).optional(),
    failoverEnabled: z.boolean().optional(),
  })
  .strict();

const runConfigurationSchema = z
  .object({
    researchDepth: z
      .enum(["quick", "shallow", "standard", "deep", "comprehensive"])
      .default("standard"),
    searchEngines: z
      .array(z.enum(["tavily", "exa", "firecrawl", "github"]))
      .max(4)
      .default(["tavily", "exa"]),
    autoApprovePlan: z.boolean().default(false),
    maxIterations: z.number().int().min(1).max(10).default(2),
    domains: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
    format: z.string().trim().min(1).max(100).optional(),
    strictVerification: z.boolean().optional(),
    contradictionFlagging: z.boolean().optional(),
    contradictionGate: z.enum(["autonomous", "human"]).optional(),
    consensusThreshold: z.number().min(0).max(100).optional(),
    modelRouting: modelRoutingSchema.optional(),
  })
  .strict();

export const createRunSchema = z
  .object({
    projectId: z.string().min(1).max(128).optional(),
    workspaceId: z.string().min(1).max(128).optional(),
    documentIds: z.array(z.string().min(1).max(128)).max(50).optional(),
    question: z.string().max(4000).optional(),
    query: z.string().max(4000).optional(),
    title: z.string().max(300).optional(),
    configuration: runConfigurationSchema.default({}),
  })
  .strict()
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

