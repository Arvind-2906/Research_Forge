"use client";

import React, { createContext, useContext, useState, useEffect } from "react";
import { authService } from "../services/authService";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  // Initialize from localStorage or active backend session
  useEffect(() => {
    async function initAuth() {
      try {
        // First check local persistence for instant responsiveness
        if (typeof window !== "undefined") {
          const storedUser = localStorage.getItem("rf_user");
          if (storedUser) {
            try {
              const parsed = JSON.parse(storedUser);
              if (parsed?.id) {
                setUser(parsed);
              }
            } catch {
              localStorage.removeItem("rf_user");
            }
          }
        }

        // Validate with backend session if available
        const res = await authService.getSession();
        if (res?.user) {
          setUser(res.user);
          setSession(res.session);
          if (typeof window !== "undefined") {
            localStorage.setItem("rf_user", JSON.stringify(res.user));
          }
        }
      } catch (err) {
        console.warn("Auth initialization check:", err);
      } finally {
        setLoading(false);
      }
    }

    initAuth();
  }, []);

  const login = async (email, password) => {
    try {
      const res = await authService.signIn(email, password);
      if (res?.user) {
        setUser(res.user);
        setSession(res.session);
        if (typeof window !== "undefined") {
          localStorage.setItem("rf_user", JSON.stringify(res.user));
        }
        return res;
      }
    } catch {
      // Offline fallback: sign in with provided credentials
      const fallbackUser = {
        id: "usr_" + Math.random().toString(36).substring(7),
        name: email.split("@")[0].replace(/[._]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || "Research Lead",
        email: email || "scientist@researchforge.ai",
        role: "Principal Lead",
        initials: (email.slice(0, 2) || "RL").toUpperCase(),
      };
      setUser(fallbackUser);
      if (typeof window !== "undefined") {
        localStorage.setItem("rf_user", JSON.stringify(fallbackUser));
      }
      return { user: fallbackUser };
    }
  };

  const loginDemo = () => {
    const demoUser = {
      id: "usr_lead_01",
      name: "Dr. David Ross",
      email: "david.ross@researchforge.ai",
      role: "Principal Lead",
      initials: "DR",
    };
    setUser(demoUser);
    if (typeof window !== "undefined") {
      localStorage.setItem("rf_user", JSON.stringify(demoUser));
    }
    return demoUser;
  };

  const register = async (name, email, password) => {
    try {
      const res = await authService.signUp(name, email, password);
      if (res?.user) {
        setUser(res.user);
        setSession(res.session);
        if (typeof window !== "undefined") {
          localStorage.setItem("rf_user", JSON.stringify(res.user));
        }
        return res;
      }
    } catch {
      // Offline fallback
      const newUser = {
        id: "usr_" + Math.random().toString(36).substring(7),
        name: name || "Research Scientist",
        email: email,
        role: "Principal Lead",
        initials: (name ? name.slice(0, 2) : "RS").toUpperCase(),
      };
      setUser(newUser);
      if (typeof window !== "undefined") {
        localStorage.setItem("rf_user", JSON.stringify(newUser));
      }
      return { user: newUser };
    }
  };

  const logout = async () => {
    try {
      await authService.signOut();
    } catch (err) {
      console.warn("Sign out err:", err);
    } finally {
      setUser(null);
      setSession(null);
      if (typeof window !== "undefined") {
        localStorage.removeItem("rf_user");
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
