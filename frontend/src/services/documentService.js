import { api } from "../lib/api/client";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("Failed to read file bytes"));
    reader.readAsDataURL(file);
  });
}

export const documentService = {
  async list(params = {}) {
    const searchParams = new URLSearchParams();
    if (params.workspaceId) searchParams.set("workspaceId", params.workspaceId);
    if (params.projectId) searchParams.set("projectId", params.projectId);
    if (params.runId) searchParams.set("runId", params.runId);
    if (params.limit) searchParams.set("limit", String(params.limit));
    const qs = searchParams.toString();
    const res = await api.get(`/documents${qs ? `?${qs}` : ""}`);
    return res.items || res.data || [];
  },

  async uploadFile({ workspaceId, projectId, runId, file }) {
    const contentBase64 = await fileToBase64(file);
    const res = await api.post("/documents/upload", {
      workspaceId,
      projectId: projectId || null,
      runId: runId || null,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      fileSize: file.size || 0,
      contentBase64,
    });
    return res.data;
  },

  async delete(documentId) {
    const res = await api.delete(`/documents/${documentId}`);
    return res.data;
  },
};
