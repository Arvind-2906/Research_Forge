const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";

let activeRefreshPromise = null;

async function attemptTokenRefresh() {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  activeRefreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/auth/token/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      });

      if (!res.ok) {
        return false;
      }

      const data = await res.json().catch(() => null);
      if (typeof window !== "undefined" && data?.session) {
        localStorage.setItem(
          "rf_session_meta",
          JSON.stringify({
            expiresAt: data.session.expiresAt,
            maxExpiresAt: data.session.maxExpiresAt,
            accessTokenExpiresAt: data.accessTokenExpiresAt,
          })
        );
      }
      return true;
    } catch {
      return false;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

function handleSessionExpired() {
  if (typeof window !== "undefined") {
    localStorage.removeItem("rf_user");
    localStorage.removeItem("rf_session_meta");
    window.dispatchEvent(new CustomEvent("rf:session-expired"));
  }
}

class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function fetchApi(endpoint, options = {}) {
  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE_URL}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

  const defaultHeaders = {
    "Content-Type": "application/json",
  };

  // If running in browser, pick up active workspace id from storage
  if (typeof window !== "undefined") {
    const activeWorkspaceId = localStorage.getItem("rf_workspace_id");
    if (activeWorkspaceId) {
      defaultHeaders["x-workspace-id"] = activeWorkspaceId;
    }
  }

  const mergedHeaders = {
    ...defaultHeaders,
    ...(options.headers || {}),
  };

  // If body is FormData, delete Content-Type to allow browser boundary calculation
  if (options.body instanceof FormData) {
    delete mergedHeaders["Content-Type"];
  }

  const response = await fetch(url, {
    credentials: "include",
    ...options,
    headers: mergedHeaders,
  });

  // Transparently refresh access token once on 401 and retry the request
  const isAuthAction =
    endpoint.includes("/auth/token/refresh") ||
    endpoint.includes("/auth/token/logout") ||
    endpoint.includes("/auth/sign-in") ||
    endpoint.includes("/auth/sign-up") ||
    endpoint.includes("/auth/sign-out");

  if (response.status === 401 && !options._isRetry && !isAuthAction) {
    const refreshed = await attemptTokenRefresh();
    if (refreshed) {
      return fetchApi(endpoint, { ...options, _isRetry: true });
    }
    handleSessionExpired();
  }

  if (options.responseType === "blob" && response.ok) {
    return await response.blob();
  }

  const contentType = response.headers.get("content-type") || "";
  let data = null;

  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    data = await response.text();
  }

  if (!response.ok) {
    const errorMsg =
      data?.error?.message ||
      data?.message ||
      `Request failed with status ${response.status}`;
    const errorCode = data?.error?.code || "HTTP_ERROR";
    const details = data?.error?.details || null;
    throw new ApiError(errorMsg, response.status, errorCode, details);
  }

  return data;
}

export const api = {
  get: (endpoint, options = {}) =>
    fetchApi(endpoint, { method: "GET", ...options }),
  getBlob: (endpoint, options = {}) =>
    fetchApi(endpoint, { method: "GET", responseType: "blob", ...options }),
  post: (endpoint, body, options = {}) =>
    fetchApi(endpoint, {
      method: "POST",
      body: body instanceof FormData ? body : JSON.stringify(body),
      ...options,
    }),
  put: (endpoint, body, options = {}) =>
    fetchApi(endpoint, {
      method: "PUT",
      body: body instanceof FormData ? body : JSON.stringify(body),
      ...options,
    }),
  patch: (endpoint, body, options = {}) =>
    fetchApi(endpoint, {
      method: "PATCH",
      body: body instanceof FormData ? body : JSON.stringify(body),
      ...options,
    }),
  delete: (endpoint, options = {}) =>
    fetchApi(endpoint, { method: "DELETE", ...options }),
};

export function subscribeToSSE(endpoint, onMessage, onError) {
  if (typeof window === "undefined") return () => {};

  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE_URL}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

  const eventSource = new EventSource(url, { withCredentials: true });

  const handleEvent = (e) => {
    try {
      const payload = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      onMessage(payload);
    } catch (err) {
      console.warn("Failed to parse SSE JSON:", err);
    }
  };

  eventSource.onmessage = handleEvent;
  eventSource.addEventListener("research_event", handleEvent);
  eventSource.addEventListener("run.status_changed", handleEvent);
  eventSource.addEventListener("run.started", handleEvent);
  eventSource.addEventListener("run.completed", handleEvent);
  eventSource.addEventListener("agent.progress", handleEvent);
  eventSource.addEventListener("agent.completed", handleEvent);
  eventSource.addEventListener("source.discovered", handleEvent);
  eventSource.addEventListener("source.extracted", handleEvent);
  eventSource.addEventListener("evidence.extracted", handleEvent);
  eventSource.addEventListener("report.completed", handleEvent);

  eventSource.onerror = (err) => {
    if (onError) onError(err);
  };

  return () => {
    eventSource.close();
  };
}

