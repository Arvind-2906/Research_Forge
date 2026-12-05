"use client";

import React, { createContext, useContext, useState, useEffect, useCallback } from "react";
import { authService } from "../services/authService";
import { isDemoAuthEnabled, resolveLocalDemoSession } from "../lib/demoAuthGuard";

const AuthContext = createContext(null);

const DEMO_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const TOKEN_REFRESH_INTERVAL_MS = 10 * 60 * 1000; // Refresh 15m access token every 10m while active

function saveSessionStorage(userObj, sessionMeta) {
  if (typeof window === "undefined") return;
  if (userObj) {
    localStorage.setItem("rf_user", JSON.stringify(userObj));
  }
  if (sessionMeta) {
    localStorage.setItem("rf_session_meta", JSON.stringify(sessionMeta));
  }
}

function clearSessionStorage() {
  if (typeof window === "undefined") return;
  localStorage.removeItem("rf_user");
  localStorage.removeItem("rf_session_meta");
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  const handleForcedExpiry = useCallback(() => {
    setUser(null);
    setSession(null);
    clearSessionStorage();
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      window.location.href = "/login?error=session_expired";
    }
  }, []);

  // Listen for 401 refresh failure events emitted by client.js
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onExpired = () => handleForcedExpiry();
    window.addEventListener("rf:session-expired", onExpired);
    return () => window.removeEventListener("rf:session-expired", onExpired);
  }, [handleForcedExpiry]);

  // Initialize from backend session & enforce strict 2h-4h expiry (purge stale localStorage)
  useEffect(() => {
    async function initAuth() {
      try {
        let localMeta = null;
        let localUser = null;

        if (typeof window !== "undefined") {
          try {
            localUser = JSON.parse(localStorage.getItem("rf_user") || "null");
            localMeta = JSON.parse(localStorage.getItem("rf_session_meta") || "null");
          } catch {
            clearSessionStorage();
          }
        }

        // Only honor Demo Access sessions in non-production development builds
        if (localMeta?.isDemo || localUser?.id === "usr_lead_01") {
          const demoState = resolveLocalDemoSession(localUser, localMeta);
          if (demoState) {
            setUser(demoState.user);
            setSession(demoState.session);
            return;
          }
          clearSessionStorage();
          if (!isDemoAuthEnabled()) {
            // Fall through to backend session check in production
          } else {
            setUser(null);
            setSession(null);
            return;
          }
        }

        // Validate real session & exchange/refresh tokens with backend
        const res = await authService.getSession();
        if (res?.user && res?.session) {
          const maxMs = new Date(res.session.maxExpiresAt || res.session.expiresAt || 0).getTime();
          if (maxMs && Date.now() >= maxMs) {
            clearSessionStorage();
            setUser(null);
            setSession(null);
            return;
          }

          let activeRes = res;
          if (res.needsTokenExchange) {
            const exchanged = await authService.exchangeTokens();
            if (exchanged?.user && exchanged?.session) {
              activeRes = exchanged;
            }
          } else if (res.needsTokenRefresh) {
            const refreshed = await authService.refreshTokens();
            if (refreshed?.user && refreshed?.session) {
              activeRes = refreshed;
            }
          }

          setUser(activeRes.user);
          setSession(activeRes.session);
          saveSessionStorage(activeRes.user, {
            expiresAt: activeRes.session.expiresAt,
            maxExpiresAt: activeRes.session.maxExpiresAt,
            accessTokenExpiresAt: activeRes.accessTokenExpiresAt,
          });
        } else {
          // Backend session invalid/expired -> clear stale localStorage user
          clearSessionStorage();
          setUser(null);
          setSession(null);
        }
      } catch (err) {
        console.warn("Auth initialization check:", err);
        clearSessionStorage();
        setUser(null);
        setSession(null);
      } finally {
        setLoading(false);
      }
    }

    initAuth();
  }, []);

  // Periodic background access-token refresh & hard ceiling enforcement
  useEffect(() => {
    if (!user || !session) return;

    const checkAndRefresh = async () => {
      const maxMs = new Date(session.maxExpiresAt || session.expiresAt || 0).getTime();
      if (maxMs && Date.now() >= maxMs) {
        handleForcedExpiry();
        return;
      }

      if (session.isDemo && isDemoAuthEnabled()) return;

      const refreshed = await authService.refreshTokens();
      if (refreshed?.session) {
        setSession(refreshed.session);
        saveSessionStorage(refreshed.user || user, {
          expiresAt: refreshed.session.expiresAt,
          maxExpiresAt: refreshed.session.maxExpiresAt,
          accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
        });
      } else {
        handleForcedExpiry();
      }
    };

    const intervalId = setInterval(checkAndRefresh, TOKEN_REFRESH_INTERVAL_MS);

    let hardLogoutTimer = null;
    const maxMs = new Date(session.maxExpiresAt || session.expiresAt || 0).getTime();
    const remainingMs = maxMs - Date.now();
    if (remainingMs > 0 && remainingMs < 24 * 60 * 60 * 1000) {
      hardLogoutTimer = setTimeout(handleForcedExpiry, remainingMs + 500);
    }

    return () => {
      clearInterval(intervalId);
      if (hardLogoutTimer) clearTimeout(hardLogoutTimer);
    };
  }, [user, session, handleForcedExpiry]);

  const login = async (email, password) => {
    const res = await authService.signIn(email, password);
    if (res?.user) {
      const tokenRes = await authService.exchangeTokens();
      const activeUser = tokenRes?.user || res.user;
      const activeSession = tokenRes?.session || res.session;

      setUser(activeUser);
      setSession(activeSession);
      saveSessionStorage(activeUser, {
        expiresAt: activeSession?.expiresAt,
        maxExpiresAt: activeSession?.maxExpiresAt,
        accessTokenExpiresAt: tokenRes?.accessTokenExpiresAt,
      });
      return { ...res, user: activeUser, session: activeSession };
    }
    throw new Error("Invalid email or password.");
  };

  const loginDemo = () => {
    if (!isDemoAuthEnabled()) {
      throw new Error("Demo authentication is disabled in production builds.");
    }
    const demoUser = {
      id: "usr_lead_01",
      name: "Dr. David Ross",
      email: "david.ross@researchforge.ai",
      role: "Principal Lead",
      initials: "DR",
    };
    const expiresAt = new Date(Date.now() + DEMO_SESSION_TTL_MS).toISOString();
    const demoSession = {
      id: "demo_session",
      isDemo: true,
      expiresAt,
      maxExpiresAt: expiresAt,
    };
    setUser(demoUser);
    setSession(demoSession);
    saveSessionStorage(demoUser, demoSession);
    return demoUser;
  };

  const register = async (name, email, password) => {
    const res = await authService.signUp(name, email, password);
    if (res?.user) {
      const tokenRes = await authService.exchangeTokens();
      const activeUser = tokenRes?.user || res.user;
      const activeSession = tokenRes?.session || res.session;

      setUser(activeUser);
      setSession(activeSession);
      saveSessionStorage(activeUser, {
        expiresAt: activeSession?.expiresAt,
        maxExpiresAt: activeSession?.maxExpiresAt,
        accessTokenExpiresAt: tokenRes?.accessTokenExpiresAt,
      });
      return { ...res, user: activeUser, session: activeSession };
    }
    throw new Error("Account registration failed.");
  };

  const logout = async () => {
    try {
      await authService.signOut();
    } catch (err) {
      console.warn("Sign out err:", err);
    } finally {
      setUser(null);
      setSession(null);
      clearSessionStorage();
      if (typeof window !== "undefined") {
        window.location.href = "/login";
      }
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        login,
        loginDemo,
        register,
        logout,
        setUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
