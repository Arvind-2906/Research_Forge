import { api, subscribeToSSE } from "../lib/api/client";

export const researchService = {
  async createRun(payload) {
    const res = await api.post("/research/runs", payload);
    return res.data || res;
  },

  async listRuns(params = {}) {
    try {
      const searchParams = new URLSearchParams();
      if (params.projectId) searchParams.set("projectId", params.projectId);
      if (params.status) searchParams.set("status", params.status);
      if (params.page) searchParams.set("page", params.page);
      if (params.limit) searchParams.set("limit", params.limit);

      const qs = searchParams.toString();
      const res = await api.get(`/research/runs${qs ? `?${qs}` : ""}`);
      const runs = res.data || res.items || [];
      return { ...res, data: runs, items: runs };
    } catch {
      return { data: [], items: [] };
    }
  },

  async getRun(runId) {
    try {
      const res = await api.get(`/research/runs/${runId}`);
      if (res?.data || res?.id) {
        return res.data || res;
      }
    } catch {
      return null;
    }
    return null;
  },

  async startRun(runId) {
    const res = await api.post(`/research/runs/${runId}/start`);
    return res.data;
  },

  async pauseRun(runId) {
    const res = await api.post(`/research/runs/${runId}/pause`);
    return res.data;
  },

  async resumeRun(runId, payload = undefined) {
    const res = await api.post(`/research/runs/${runId}/resume`, payload);
    return res.data;
  },

  async cancelRun(runId) {
    const res = await api.post(`/research/runs/${runId}/cancel`);
    return res.data;
  },

  async deleteRun(runId) {
    if (typeof window !== "undefined") {
      try {
        const stored = JSON.parse(localStorage.getItem("rf_runs") || "[]");
        localStorage.setItem("rf_runs", JSON.stringify(stored.filter((r) => r.id !== runId)));
      } catch {}
    }
    const res = await api.delete(`/research/runs/${runId}`);
    return res.data;
  },

  async clearAllRuns() {
    if (typeof window !== "undefined") {
      try {
        localStorage.removeItem("rf_runs");
      } catch {}
    }
    const res = await api.delete(`/research/runs`);
    return res.data;
  },

  async getEvents(runId, limit = 100) {
    try {
      const res = await api.get(`/research/runs/${runId}/events?limit=${limit}`);
      return res.data || [];
    } catch {
      return [];
    }
  },

  async getTasks(runId) {
    try {
      const res = await api.get(`/research/runs/${runId}/tasks`);
      return res.data || [];
    } catch {
      return [];
    }
  },

  async getAgents(runId) {
    try {
      const res = await api.get(`/research/runs/${runId}/agents`);
      return res.data || [];
    } catch {
      return [];
    }
  },

  async getSources(runId) {
    try {
      const res = await api.get(`/research/runs/${runId}/sources`);
      return res.data || [];
    } catch {
      return [];
    }
  },

  async getEvidence(runId) {
    try {
      const res = await api.get(`/research/runs/${runId}/evidence`);
      return res.data || [];
    } catch {
      return [];
    }
  },

  async getPlan(runId) {
    try {
      const res = await api.get(`/plans/${runId}`);
      return res.data;
    } catch {
      return null;
    }
  },

  async approvePlan(planId, feedback = "") {
    const res = await api.post(`/plans/${planId}/approve`, { feedback });
    return res.data;
  },

  async rejectPlan(planId, reason = "") {
    const res = await api.post(`/plans/${planId}/reject`, { reason });
    return res.data;
  },

  subscribeToRunStream(runId, onMessage, onError) {
    return subscribeToSSE(`/research/runs/${runId}/events/stream`, onMessage, onError);
  },
};

