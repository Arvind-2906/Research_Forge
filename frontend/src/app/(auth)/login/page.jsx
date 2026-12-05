"use client";

import React, { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "../../../context/AuthContext";
import { isDemoAuthEnabled } from "../../../lib/demoAuthGuard";

function AuthForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, login, register, loginDemo } = useAuth();

  const [mode, setMode] = useState("signin"); // "signin" | "signup"
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // If already logged in, redirect directly to dashboard
  useEffect(() => {
    if (user) {
      router.replace("/dashboard");
    }
  }, [user, router]);

  // Read any error query parameter from OAuth redirects
  useEffect(() => {
    const errCode = searchParams?.get("error");
    if (errCode) {
      if (errCode === "session_expired") {
        setError("Your session expired (2h idle / 4h max lifetime). Please sign in again.");
      } else if (errCode === "state_mismatch") {
        setError("OAuth session expired or state mismatched. Please try signing in again.");
      } else if (errCode === "access_denied") {
        setError("Sign-in request was canceled.");
      } else {
        setError(`Authentication notice: ${errCode.replace(/_/g, " ")}`);
      }
    }
  }, [searchParams]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (mode === "signin") {
        await login(email, password);
      } else {
        await register(name || "Research Scientist", email, password);
      }
      router.push("/dashboard");
    } catch (err) {
      setError(err?.message || "Authentication failed. You can also explore via Demo Access below.");
    } finally {
      setLoading(false);
    }
  };

  const handleDemoAccess = () => {
    loginDemo();
    router.push("/dashboard");
  };

  const handleOAuth = async (provider) => {
    setError("");
    setLoading(true);
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
    try {
      // 1. Try Better-Auth native sign-in endpoint with disableRedirect
      const response = await fetch(`${apiUrl}/auth/sign-in/social`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          provider,
          callbackURL: `${window.location.origin}/dashboard`,
          errorCallbackURL: `${window.location.origin}/login`,
          disableRedirect: true,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        if (data?.url) {
          window.location.href = data.url;
          return;
        }
      }

      // 2. Direct backend OAuth redirector with forwarded cookies
      window.location.href = `${apiUrl}/auth/oauth/${provider}?callbackURL=${encodeURIComponent(
        window.location.origin + "/dashboard"
      )}`;
    } catch {
      // 3. Direct redirect fallback
      window.location.href = `${apiUrl}/auth/oauth/${provider}?callbackURL=${encodeURIComponent(
        window.location.origin + "/dashboard"
      )}`;
    }
  };

  return (
    <div className="min-h-screen bg-[#faf9f5] flex items-center justify-center p-6 lg:p-12">
      <div className="w-full max-w-5xl min-h-[640px] flex rounded-2xl overflow-hidden shadow-[0_20px_60px_-15px_rgba(0,0,0,0.07)] border border-neutral-200/60 bg-white">
        {/* Left Editorial Branding Panel */}
        <div className="hidden lg:flex lg:w-[48%] bg-[#121316] text-white flex-col justify-between p-12 relative overflow-hidden select-none">
          <div className="relative z-10 flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-[#006972] to-[#83f0fd] flex items-center justify-center font-mono-code font-bold text-xs text-black">
              RF
            </div>
            <div>
              <span className="font-title-sm text-base font-semibold tracking-tight text-white block">
                ResearchForge
              </span>
              <span className="font-mono-meta text-[10px] text-neutral-400 uppercase tracking-widest block">
                Autonomous Workspace
              </span>
            </div>
          </div>

          <div className="relative z-10 my-auto py-10 max-w-md">
            <h1 className="font-headline-lg text-4xl font-normal leading-[1.15] tracking-tight text-white mb-4">
              Research deeper. <br />
              <span className="italic text-neutral-300 font-light">Think clearer.</span>
            </h1>
            <p className="font-body-md text-neutral-400 text-sm leading-relaxed">
              An autonomous intelligence workspace orchestrating multi-agent consensus swarms to transform complex inquiries into verified scientific dossiers.
            </p>
          </div>

          <div className="relative z-10 pt-6 border-t border-white/10 flex items-center justify-between text-xs text-neutral-400 font-mono-meta">
            <span className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[#83f0fd]" />
              Consensus Protocol v2.4
            </span>
            <span>Cryptographically Verified</span>
          </div>
        </div>

        {/* Right Authentication Form Column */}
        <div className="w-full lg:w-[52%] bg-white flex flex-col justify-between p-8 sm:p-12">
          {/* Top Switcher */}
          <div className="flex items-center justify-between">
            <div className="lg:hidden flex items-center gap-2">
              <div className="w-7 h-7 rounded bg-[#121316] text-white flex items-center justify-center font-mono-code font-bold text-xs">
                RF
              </div>
              <span className="font-title-sm text-sm font-bold text-neutral-900">ResearchForge</span>
            </div>

            <div className="flex items-center bg-neutral-100 p-1 rounded-lg ml-auto border border-neutral-200">
              <button
                type="button"
                onClick={() => setMode("signin")}
                className={`px-4 py-1.5 rounded-md text-xs font-medium transition-all ${
                  mode === "signin"
                    ? "bg-white text-neutral-900 shadow-sm"
                    : "text-neutral-500 hover:text-neutral-900"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => setMode("signup")}
                className={`px-4 py-1.5 rounded-md text-xs font-medium transition-all ${
                  mode === "signup"
                    ? "bg-white text-neutral-900 shadow-sm"
                    : "text-neutral-500 hover:text-neutral-900"
                }`}
              >
                Create Account
              </button>
            </div>
          </div>

          {/* Form Body */}
          <div className="w-full max-w-sm mx-auto my-auto py-6">
            <div className="mb-6">
              <h2 className="font-headline-md text-2xl text-neutral-900 font-normal tracking-tight">
                {mode === "signin" ? "Welcome back" : "Create your workspace"}
              </h2>
              <p className="font-body-sm text-xs text-neutral-500 mt-1">
                {mode === "signin"
                  ? "Enter your credentials to access your autonomous research fleet."
                  : "Start synthesizing literature with verified epistemic consensus."}
              </p>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-xs border border-red-200">
                {error}
              </div>
            )}

            {/* Quick Demo Access Pill (disabled by default; explicit opt-in via NEXT_PUBLIC_ENABLE_DEMO_AUTH=true) */}
            {isDemoAuthEnabled() && (
              <div className="mb-5">
                <button
                  type="button"
                  onClick={handleDemoAccess}
                  className="w-full py-2.5 px-4 rounded-lg bg-[#faf9f5] hover:bg-neutral-100 border border-neutral-300 text-neutral-800 text-xs font-medium flex items-center justify-between transition-all group shadow-sm"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[#006972] animate-pulse" />
                    <span>Explore Demo Workspace (Instant Access)</span>
                  </div>
                  <span className="material-symbols-outlined text-[16px] text-neutral-400 group-hover:translate-x-0.5 transition-transform">
                    arrow_forward
                  </span>
                </button>
              </div>
            )}

            <div className="relative flex items-center justify-center my-5">
              <div className="w-full h-px bg-neutral-200" />
              <span className="absolute px-3 bg-white font-mono-meta text-[10px] text-neutral-400 uppercase tracking-widest">
                or sign in with
              </span>
            </div>

            {/* Social SSO */}
            <div className="grid grid-cols-2 gap-2 mb-5">
              <button
                type="button"
                onClick={() => handleOAuth("google")}
                className="flex items-center justify-center gap-2 py-2 px-3 bg-white hover:bg-neutral-50 border border-neutral-200 rounded-lg text-xs font-medium text-neutral-700 transition-colors shadow-sm"
              >
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24">
                  <path
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    fill="#4285F4"
                  />
                  <path
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    fill="#34A853"
                  />
                  <path
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                    fill="#FBBC05"
                  />
                  <path
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                    fill="#EA4335"
                  />
                </svg>
                <span>Google</span>
              </button>

              <button
                type="button"
                onClick={() => handleOAuth("github")}
                className="flex items-center justify-center gap-2 py-2 px-3 bg-white hover:bg-neutral-50 border border-neutral-200 rounded-lg text-xs font-medium text-neutral-700 transition-colors shadow-sm"
              >
                <svg className="w-3.5 h-3.5 fill-current text-neutral-900" viewBox="0 0 24 24">
                  <path
                    clipRule="evenodd"
                    fillRule="evenodd"
                    d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
                  />
                </svg>
                <span>GitHub</span>
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
              {mode === "signup" && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-medium text-neutral-600">Full Name</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3.5 py-2 bg-neutral-50 focus:bg-white text-neutral-900 text-xs rounded-lg border border-neutral-200 focus:outline-none focus:border-[#006972] transition-colors"
                    placeholder="Dr. David Ross"
                    type="text"
                    required
                  />
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-neutral-600">Email Address</label>
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2 bg-neutral-50 focus:bg-white text-neutral-900 text-xs rounded-lg border border-neutral-200 focus:outline-none focus:border-[#006972] transition-colors"
                  placeholder="name@lab.org"
                  required
                  type="email"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-neutral-600">Password</label>
                <input
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2 bg-neutral-50 focus:bg-white text-neutral-900 text-xs rounded-lg border border-neutral-200 focus:outline-none focus:border-[#006972] transition-colors"
                  placeholder="••••••••••••"
                  required
                  type="password"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full mt-2 py-2.5 px-4 bg-[#121316] hover:bg-neutral-800 text-white text-xs font-medium rounded-lg shadow-sm transition-all flex items-center justify-center gap-2"
              >
                {loading ? (
                  <span>Verifying...</span>
                ) : (
                  <>
                    <span>{mode === "signin" ? "Sign In" : "Create Account"}</span>
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </>
                )}
              </button>
            </form>
          </div>

          <div className="text-center pt-4 border-t border-neutral-100">
            <span className="font-mono-meta text-[10px] text-neutral-400">
              Encrypted Enclave · Zero Data Egress
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#faf9f5]" />}>
      <AuthForm />
    </Suspense>
  );
}
