"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../context/AuthContext";

export default function HomePage() {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading) {
      if (user) {
        router.replace("/dashboard");
      } else {
        router.replace("/login");
      }
    }
  }, [user, loading, router]);

  return (
    <div className="min-h-screen bg-[#faf9f5] flex items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <div className="w-8 h-8 rounded bg-gradient-to-tr from-[#006972] to-[#83f0fd] animate-pulse" />
        <span className="font-mono-meta text-[11px] uppercase tracking-widest text-neutral-500">
          Initializing ResearchForge
        </span>
      </div>
    </div>
  );
}
