import { api } from "../lib/api/client";

export const authService = {
  async signIn(email, password) {
    return api.post("/auth/sign-in/email", { email, password });
  },

  async signUp(name, email, password) {
    return api.post("/auth/sign-up/email", { name, email, password });
  },

  async signOut() {
    return api.post("/auth/token/logout", {});
  },

  async exchangeTokens() {
    try {
      return await api.post("/auth/token/exchange", {});
    } catch {
      return null;
    }
  },

  async refreshTokens() {
    try {
      return await api.post("/auth/token/refresh", {});
    } catch {
      return null;
    }
  },

  async getSession() {
    try {
      const res = await api.get("/auth/token/session");
      return res;
    } catch {
      return null;
    }
  },
};

