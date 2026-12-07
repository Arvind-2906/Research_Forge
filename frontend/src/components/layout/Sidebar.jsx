"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import {
  getUserInitials,
  getSafeUserAvatarUrl,
  getUserAvatarColor,
  formatUserRoleLabel,
} from "../../lib/userDisplay";

export default function Sidebar() {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { currentWorkspace } = useWorkspace();
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.image]);

  const initials = getUserInitials(user);
  const avatarUrl = !avatarFailed ? getSafeUserAvatarUrl(user) : null;
  const avatarColor = getUserAvatarColor(user);
  const roleLabel = formatUserRoleLabel(user, currentWorkspace);

  const workspaceNavItems = [
    { label: "Overview", href: "/dashboard", icon: "dashboard" },
    { label: "New Research", href: "/research/new", icon: "biotech" },
    { label: "Research History", href: "/history", icon: "history" },
    { label: "Projects", href: "/projects", icon: "folder" },
    { label: "Reports", href: "/reports", icon: "article" },
    { label: "Knowledge Base", href: "/knowledge-base", icon: "database" },
  ];

  const intelligenceNavItems = [
    {
      label: "Agent Activity",
      href: "/agent-activity",
      icon: "smart_toy",
    },
    {
      label: "MCP Integrations",
      href: "/mcp-integrations",
      icon: "hub",
    },
  ];

  const isActive = (href) => {
    if (href === "/dashboard") return pathname === "/dashboard" || pathname === "/";
    return pathname.startsWith(href);
  };

  const activeLinkClass =
    "bg-white/[0.08] text-white border-l-2 border-[#83f0fd] font-medium";
  const inactiveLinkClass =
    "text-neutral-400 hover:text-white hover:bg-white/[0.04] font-normal";

  return (
    <aside className="fixed left-0 top-0 h-screen w-64 bg-[#111215] z-50 flex flex-col justify-between select-none border-r border-white/[0.06]">
      <div className="flex flex-col flex-1 overflow-y-auto">
        {/* Brand Header */}
        <div className="h-16 px-5 flex items-center gap-3 border-b border-white/[0.06]">
          <div className="w-7 h-7 rounded-md bg-gradient-to-tr from-[#006972] to-[#83f0fd] flex items-center justify-center text-black font-bold font-mono-code text-xs">
            RF
          </div>
          <div className="flex flex-col min-w-0">
            <span className="font-title-sm text-sm text-white font-semibold tracking-tight truncate">
              ResearchForge
            </span>
            <span className="font-mono-meta text-[10px] text-neutral-500 uppercase tracking-wider truncate">
              Autonomous Fleet
            </span>
          </div>
        </div>

        {/* Section: Workspace */}
        <div className="px-5 pt-6 pb-2">
          <span className="font-mono-meta text-[10px] text-neutral-500 uppercase tracking-wider block">
            Workspace
          </span>
        </div>

        <nav className="flex flex-col px-2.5 gap-0.5">
          {workspaceNavItems.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 px-3 py-2 rounded-md transition-colors text-xs ${
                  active ? activeLinkClass : inactiveLinkClass
                }`}
              >
                <span className="material-symbols-outlined text-[17px] opacity-80">
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Section: Intelligence */}
        <div className="px-5 pt-6 pb-2">
          <span className="font-mono-meta text-[10px] text-neutral-500 uppercase tracking-wider block">
            Intelligence
          </span>
        </div>

        <nav className="flex flex-col px-2.5 gap-0.5">
          {intelligenceNavItems.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between px-3 py-2 rounded-md transition-colors text-xs ${
                  active ? activeLinkClass : inactiveLinkClass
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-[17px] opacity-80">
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </div>
                {item.badge && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono-meta uppercase tracking-wider bg-[#006972]/30 text-[#83f0fd]">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Bottom Footer Section */}
      <div className="p-4 border-t border-white/[0.06] flex flex-col gap-3 bg-[#111215]">
        {/* Settings Navigation */}
        <Link
          href="/settings"
          className={`flex items-center gap-3 px-3 py-1.5 rounded-md transition-colors text-xs ${
            isActive("/settings") ? activeLinkClass : inactiveLinkClass
          }`}
        >
          <span className="material-symbols-outlined text-[17px] opacity-80">settings</span>
          <span>Settings</span>
        </Link>

        {/* User Profile & Sign Out Card */}
        <div className="flex items-center justify-between pt-2 border-t border-white/[0.06] px-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              style={avatarUrl ? undefined : { backgroundColor: avatarColor }}
              className="w-7 h-7 rounded-md overflow-hidden flex items-center justify-center text-white font-mono-code text-[11px] font-bold shrink-0"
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
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs text-white font-medium truncate">
                {user?.name || "Researcher"}
              </span>
              <span className="text-[10px] text-neutral-400 truncate">
                {roleLabel}
              </span>
            </div>
          </div>
          <button
            onClick={logout}
            className="text-neutral-400 hover:text-red-400 transition-colors p-1 rounded"
            title="Sign Out"
          >
            <span className="material-symbols-outlined text-[17px]">logout</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
