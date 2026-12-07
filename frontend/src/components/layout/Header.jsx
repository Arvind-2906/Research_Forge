"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWorkspace } from "../../context/WorkspaceContext";
import { useAuth } from "../../context/AuthContext";
import { getUserInitials, getSafeUserAvatarUrl, getUserAvatarColor } from "../../lib/userDisplay";

export default function Header() {
  const router = useRouter();
  const { currentWorkspace, workspaces, selectWorkspace } = useWorkspace();
  const { user, logout } = useAuth();
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.image]);

  const initials = getUserInitials(user);
  const avatarUrl = !avatarFailed ? getSafeUserAvatarUrl(user) : null;
  const avatarColor = getUserAvatarColor(user);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      router.push(`/history?search=${encodeURIComponent(searchQuery.trim())}`);
    }
  };

  return (
    <header className="sticky top-0 z-40 w-full h-16 bg-[#faf9f5] border-b border-neutral-200/80 px-8 flex items-center justify-between shrink-0 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
      {/* Left: Workspace Selector */}
      <div className="flex items-center gap-4 relative">
        <div
          onClick={() => setShowWorkspaceMenu(!showWorkspaceMenu)}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-neutral-200/80 cursor-pointer hover:border-neutral-300 transition-colors select-none shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
        >
          <span className="text-xs text-neutral-600 font-medium">
            {currentWorkspace?.name || "Quantum & AI Systems Lab"}
          </span>
          <span className="material-symbols-outlined text-[15px] text-neutral-400">
            expand_more
          </span>
        </div>

        {/* Dropdown Menu for Workspaces */}
        {showWorkspaceMenu && (
          <div className="absolute top-11 left-0 w-64 bg-white border border-neutral-200 shadow-xl rounded-xl py-1 z-50">
            <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-neutral-400 font-mono-meta border-b border-neutral-100">
              Workspaces
            </div>
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                onClick={() => {
                  selectWorkspace(ws);
                  setShowWorkspaceMenu(false);
                }}
                className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between hover:bg-neutral-50 transition-colors ${
                  ws.id === currentWorkspace?.id
                    ? "font-medium text-[#006972]"
                    : "text-neutral-700"
                }`}
              >
                <span className="truncate">{ws.name}</span>
                {ws.id === currentWorkspace?.id && (
                  <span className="material-symbols-outlined text-[15px] text-[#006972]">
                    check
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Middle: Universal Search Bar */}
      <div className="flex-1 max-w-md mx-6">
        <form onSubmit={handleSearchSubmit} className="relative flex items-center">
          <span className="material-symbols-outlined absolute left-3 text-[17px] text-neutral-400">
            search
          </span>
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-10 py-1.5 rounded-lg bg-white border border-neutral-200/80 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#006972] transition-colors shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            placeholder="Search research, claims, or dossiers... (⌘K)"
            type="text"
          />
          <kbd className="absolute right-2.5 px-1.5 py-0.5 rounded bg-neutral-100 border border-neutral-200 text-[10px] text-neutral-400 font-mono-meta select-none">
            ⌘K
          </kbd>
        </form>
      </div>

      {/* Right Actions */}
      <div className="flex items-center gap-3">
        {/* Status Indicator */}
        <div className="hidden lg:flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/60">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-[11px] font-medium text-emerald-800">
            Swarm Fleet Online
          </span>
        </div>

        {/* New Synthesis CTA */}
        <Link
          href="/research/new"
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#121316] text-white hover:bg-neutral-800 transition-all text-xs font-medium shadow-sm hover:shadow"
        >
          <span className="material-symbols-outlined text-[15px]">add</span>
          <span>New Research</span>
        </Link>

        {/* User Avatar with Dropdown */}
        <div className="relative">
          <button
            onClick={() => setShowUserMenu(!showUserMenu)}
            style={avatarUrl ? undefined : { backgroundColor: avatarColor }}
            className="w-8 h-8 rounded-full overflow-hidden flex items-center justify-center text-white text-xs font-semibold focus:outline-none ring-2 ring-transparent hover:ring-neutral-200 transition-all"
            title={user?.name || user?.email || "Account"}
          >
            {avatarUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={avatarUrl}
                alt={user?.name || "User avatar"}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              initials
            )}
          </button>

          {showUserMenu && (
            <div className="absolute right-0 top-10 w-48 bg-white border border-neutral-200 shadow-xl rounded-xl py-1 z-50">
              <div className="px-3 py-2 border-b border-neutral-100">
                <span className="text-xs font-semibold text-neutral-900 block truncate">
                  {user?.name || "Researcher"}
                </span>
                <span className="text-[11px] text-neutral-500 block truncate">
                  {user?.email || ""}
                </span>
              </div>
              <Link
                href="/settings"
                onClick={() => setShowUserMenu(false)}
                className="w-full text-left px-3 py-2 text-xs text-neutral-700 hover:bg-neutral-50 flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-[16px] text-neutral-400">
                  settings
                </span>
                <span>Settings</span>
              </Link>
              <button
                onClick={() => {
                  setShowUserMenu(false);
                  logout();
                }}
                className="w-full text-left px-3 py-2 text-xs text-red-600 hover:bg-red-50 flex items-center gap-2 border-t border-neutral-100"
              >
                <span className="material-symbols-outlined text-[16px] text-red-500">
                  logout
                </span>
                <span>Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
