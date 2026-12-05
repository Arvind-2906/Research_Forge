import { api } from "../lib/api/client";

export const knowledgeGraphService = {
  async getNodes(params = {}) {
    const searchParams = new URLSearchParams();
    if (params.workspaceId) searchParams.set("workspaceId", params.workspaceId);
    if (params.type && params.type !== "all") searchParams.set("type", params.type);
    if (params.search) searchParams.set("search", params.search);
    if (params.limit) searchParams.set("limit", String(params.limit));
    const qs = searchParams.toString();
    const res = await api.get(`/knowledge-graph/nodes${qs ? `?${qs}` : ""}`);
    return res.items || res.data || [];
  },

  async getSnapshot(params = {}) {
    const searchParams = new URLSearchParams();
    if (params.workspaceId) searchParams.set("workspaceId", params.workspaceId);
    if (params.projectId) searchParams.set("projectId", params.projectId);
    if (params.runId) searchParams.set("runId", params.runId);
    if (params.type && params.type !== "all") searchParams.set("type", params.type);
    if (params.search) searchParams.set("search", params.search);
    if (params.limit) searchParams.set("limit", String(params.limit));
    const qs = searchParams.toString();
    const res = await api.get(`/knowledge-graph/snapshot${qs ? `?${qs}` : ""}`);
    return res.data || { nodes: [], edges: [] };
  },

  async getNode(nodeId) {
    const res = await api.get(`/knowledge-graph/nodes/${nodeId}`);
    return res.data;
  },

  async getNeighborhood(nodeId) {
    const res = await api.get(`/knowledge-graph/neighborhood/${nodeId}`);
    return res.data;
  },

  async search(query, workspaceId, limit = 25, runId = undefined, projectId = undefined) {
    const res = await api.post("/knowledge-graph/search", {
      query,
      workspaceId,
      ...(projectId ? { projectId } : {}),
      ...(runId ? { runId } : {}),
      limit,
    });
    return res.data || [];
  },

  async populateFromRun(runId) {
    const res = await api.post(`/knowledge-graph/populate-from-run/${runId}`, {});
    return res.data;
  },

  async syncCompleted(workspaceId, projectId = undefined) {
    const res = await api.post("/knowledge-graph/sync-completed", {
      workspaceId,
      ...(projectId ? { projectId } : {}),
    });
    return res.data;
  },

  async deleteNode(nodeId) {
    const res = await api.delete(`/knowledge-graph/nodes/${nodeId}`);
    return res.data;
  },
};
