"use client";

import React, { createContext, useContext, useState, useEffect } from "react";
import { workspaceService } from "../services/workspaceService";

const WorkspaceContext = createContext(null);

const DEFAULT_WORKSPACE = {
  id: "ws_default_01",
  name: "Quantum & AI Systems Lab",
  version: "v2.4",
  slug: "quantum-ai-systems",
  role: "OWNER",
  creditsUsed: 4820,
  creditsTotal: 5000,
};

export function WorkspaceProvider({ children }) {
  const [workspaces, setWorkspaces] = useState([DEFAULT_WORKSPACE]);
  const [currentWorkspace, setCurrentWorkspace] = useState(DEFAULT_WORKSPACE);
  const [loading, setLoading] = useState(true);

  const refreshWorkspaces = async () => {
    try {
      const data = await workspaceService.list();
      if (Array.isArray(data) && data.length > 0) {
        setWorkspaces(data);
        const savedId = typeof window !== "undefined" ? localStorage.getItem("rf_workspace_id") : null;
        const validSavedId = savedId && savedId !== "ws_default_01" ? savedId : null;
        const matched = validSavedId ? data.find((w) => w.id === validSavedId) : null;
        const selected = matched || data[0];
        setCurrentWorkspace(selected);
        if (typeof window !== "undefined") {
          localStorage.setItem("rf_workspace_id", selected.id);
        }
      } else {
        // Fallback: try creating workspace on backend
        try {
          const created = await workspaceService.create({ name: "Quantum & AI Systems Lab" });
          if (created?.id) {
            setWorkspaces([created]);
            setCurrentWorkspace(created);
            if (typeof window !== "undefined") {
              localStorage.setItem("rf_workspace_id", created.id);
            }
            return;
          }
        } catch {}

        setWorkspaces([DEFAULT_WORKSPACE]);
        setCurrentWorkspace(DEFAULT_WORKSPACE);
      }
    } catch {
      setWorkspaces([DEFAULT_WORKSPACE]);
      setCurrentWorkspace(DEFAULT_WORKSPACE);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshWorkspaces();
  }, []);

  const selectWorkspace = (workspace) => {
    setCurrentWorkspace(workspace);
    if (typeof window !== "undefined") {
      localStorage.setItem("rf_workspace_id", workspace.id);
    }
  };

  const updateWorkspace = async (workspaceId, data) => {
    const updated = await workspaceService.update(workspaceId, data);
    if (updated?.id) {
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === updated.id ? { ...w, ...updated } : w))
      );
      setCurrentWorkspace((prev) =>
        prev?.id === updated.id ? { ...prev, ...updated } : prev
      );
    }
    return updated;
  };

  return (
    <WorkspaceContext.Provider
      value={{
        workspaces,
        currentWorkspace,
        selectWorkspace,
        updateWorkspace,
        refreshWorkspaces,
        loading,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider");
  }
  return context;
}

