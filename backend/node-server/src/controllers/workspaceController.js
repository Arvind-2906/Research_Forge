import { WorkspaceService } from "../services/workspaceService.js";
import { AIEngineClient } from "../services/aiEngineClient.js";
import {
  createWorkspaceSchema,
  updateWorkspaceSchema,
  addMemberSchema,
  updateMemberRoleSchema,
} from "../validators/workspaceValidator.js";

const DEFAULT_MODEL_CATALOG = {
  providers: { groq: true, huggingface: true },
  defaults: {
    primary_model: "openai/gpt-oss-120b",
    lightweight_model: "openai/gpt-oss-20b",
    extraction_model: "openai/gpt-oss-20b",
    embedding_model: "BAAI/bge-small-en-v1.5",
    embedding_dimension: 384,
  },
  available_llm_models: [
    {
      id: "openai/gpt-oss-120b",
      label: "GPT-OSS 120B (Groq Primary Reasoning)",
      provider: "Groq",
      tier: "primary",
    },
    {
      id: "openai/gpt-oss-20b",
      label: "GPT-OSS 20B (Groq Fast & Structured)",
      provider: "Groq",
      tier: "lightweight",
    },
    {
      id: "llama-3.3-70b-versatile",
      label: "Llama 3.3 70B Versatile (Groq)",
      provider: "Groq",
      tier: "primary",
    },
    {
      id: "llama-3.1-8b-instant",
      label: "Llama 3.1 8B Instant (Groq)",
      provider: "Groq",
      tier: "lightweight",
    },
    {
      id: "qwen/qwen3-32b",
      label: "Qwen 3 32B (Groq Reasoning)",
      provider: "Groq",
      tier: "primary",
    },
  ],
  embedding_models: [
    {
      id: "BAAI/bge-small-en-v1.5",
      label: "BAAI/bge-small-en-v1.5 (384-d pgvector)",
      provider: "Hugging Face / FastEmbed",
      dimension: 384,
    },
  ],
};

export class WorkspaceController {
  static async getModels(req, res) {
    try {
      const catalog = await AIEngineClient.get("/models");
      if (catalog && catalog.defaults) {
        return res.status(200).json({ success: true, data: catalog });
      }
    } catch {
      // Fallback to active ResearchForge defaults if AI Engine is restarting
    }
    return res.status(200).json({ success: true, data: DEFAULT_MODEL_CATALOG });
  }
  static async list(req, res, next) {
    try {
      const workspaces = await WorkspaceService.listWorkspaces(req.user.id);
      res.status(200).json({ success: true, data: workspaces });
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    try {
      const validated = createWorkspaceSchema.parse(req.body);
      const workspace = await WorkspaceService.createWorkspace(req.user.id, validated);
      res.status(201).json({ success: true, data: workspace });
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const workspace = await WorkspaceService.getWorkspaceById(req.params.workspaceId, req.user.id);
      res.status(200).json({ success: true, data: workspace });
    } catch (error) {
      next(error);
    }
  }

  static async update(req, res, next) {
    try {
      const validated = updateWorkspaceSchema.parse(req.body);
      const updated = await WorkspaceService.updateWorkspace(req.params.workspaceId, req.user.id, validated);
      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }

  static async delete(req, res, next) {
    try {
      const result = await WorkspaceService.deleteWorkspace(req.params.workspaceId, req.user.id);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  static async listMembers(req, res, next) {
    try {
      const members = await WorkspaceService.listMembers(req.params.workspaceId);
      res.status(200).json({ success: true, data: members });
    } catch (error) {
      next(error);
    }
  }

  static async addMember(req, res, next) {
    try {
      const validated = addMemberSchema.parse(req.body);
      const member = await WorkspaceService.addMember(req.params.workspaceId, req.user.id, validated);
      res.status(201).json({ success: true, data: member });
    } catch (error) {
      next(error);
    }
  }

  static async updateMemberRole(req, res, next) {
    try {
      const validated = updateMemberRoleSchema.parse(req.body);
      const updated = await WorkspaceService.updateMemberRole(
        req.params.workspaceId,
        req.user.id,
        req.params.memberId,
        validated.role
      );
      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }

  static async removeMember(req, res, next) {
    try {
      const result = await WorkspaceService.removeMember(
        req.params.workspaceId,
        req.user.id,
        req.params.memberId
      );
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
}

