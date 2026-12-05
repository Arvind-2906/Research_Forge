import { api } from "../lib/api/client";

export const projectService = {
  async list(workspaceId) {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    const res = await api.get(`/projects${query}`);
    return res.data || res.items || [];
  },

  async getById(projectId) {
    const res = await api.get(`/projects/${projectId}`);
    return res.data;
  },

  async create(data) {
    const payload = {
      ...data,
      title: data.title || data.name,
    };
    const res = await api.post("/projects", payload);
    return res.data;
  },

  async update(projectId, data) {
    const res = await api.patch(`/projects/${projectId}`, data);
    return res.data;
  },

  async delete(projectId) {
    const res = await api.delete(`/projects/${projectId}`);
    return res.data;
  },

  async getDocuments(projectId, limit = 50) {
    const res = await api.get(`/projects/${projectId}/documents?limit=${limit}`);
    return res.items || res.data || [];
  },

  async attachRuns(projectId, runIds) {
    const res = await api.post(`/projects/${projectId}/runs/attach`, { runIds });
    return res.data;
  },

  async removeRun(projectId, runId) {
    const res = await api.delete(`/projects/${projectId}/runs/${runId}`);
    return res.data;
  },
};

