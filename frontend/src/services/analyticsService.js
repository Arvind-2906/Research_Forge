import { api } from "../lib/api/client";

export const analyticsService = {
  async getOverview(workspaceId) {
    const url = workspaceId ? `/analytics/overview?workspaceId=${encodeURIComponent(workspaceId)}` : "/analytics/overview";
    const res = await api.get(url);
    return res.data;
  },

  async getUsage(timeRange = "30d", workspaceId) {
    const params = new URLSearchParams({ range: timeRange });
    if (workspaceId) params.append("workspaceId", workspaceId);
    const res = await api.get(`/analytics/usage?${params.toString()}`);
    return res.data;
  },

  async getRuns(workspaceId) {
    const url = workspaceId ? `/analytics/runs?workspaceId=${encodeURIComponent(workspaceId)}` : "/analytics/runs";
    const res = await api.get(url);
    return res.data;
  },

  async getAgents(workspaceId) {
    const url = workspaceId ? `/analytics/agents?workspaceId=${encodeURIComponent(workspaceId)}` : "/analytics/agents";
    const res = await api.get(url);
    return res.data;
  },

  async getModels(workspaceId) {
    const url = workspaceId ? `/analytics/models?workspaceId=${encodeURIComponent(workspaceId)}` : "/analytics/models";
    const res = await api.get(url);
    return res.data;
  },

  async getMcp(workspaceId) {
    const url = workspaceId ? `/analytics/mcp?workspaceId=${encodeURIComponent(workspaceId)}` : "/analytics/mcp";
    const res = await api.get(url);
    return res.data;
  },

  async getActivity(workspaceId) {
    const url = workspaceId
      ? `/analytics/activity?workspaceId=${encodeURIComponent(workspaceId)}`
      : "/analytics/activity";
    const res = await api.get(url);
    return res.data;
  },
};

