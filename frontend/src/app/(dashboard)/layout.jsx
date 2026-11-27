"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "../../components/layout/Sidebar";
import Header from "../../components/layout/Header";
import { useAuth } from "../../context/AuthContext";

export default function DashboardLayout({ children }) {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div className="min-h-screen bg-[#faf9f5] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-8 h-8 rounded bg-gradient-to-tr from-[#006972] to-[#83f0fd] animate-pulse" />
          <span className="font-mono-meta text-[11px] uppercase tracking-widest text-neutral-400">
            Verifying Workspace Credentials
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf9f5] antialiased">
      <Sidebar />
      <div className="pl-64 flex flex-col min-h-screen">
        <Header />
        <main className="flex-1 px-8 py-8 lg:px-12 lg:py-10 max-w-[1560px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
