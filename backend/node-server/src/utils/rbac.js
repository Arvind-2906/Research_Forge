import { AppError } from "../middleware/errorHandler.js";

/**
 * Resolves the caller's effective role in a loaded workspace record (with `members` filtered to userId).
 */
export function resolveWorkspaceRole(workspace, userId) {
  if (!workspace || !userId) return null;
  if (workspace.ownerId === userId) return "OWNER";
  const member = Array.isArray(workspace.members)
    ? workspace.members.find((m) => m.userId === userId) || workspace.members[0]
    : null;
  return member?.role || null;
}

/**
 * Enforces write access (OWNER, ADMIN, or MEMBER) on non-destructive mutations, rejecting VIEWER.
 */
export function assertWriteWorkspacePermission({
  workspace,
  userId,
  resourceLabel = "workspace resource",
}) {
  const role = resolveWorkspaceRole(workspace, userId);
  if (!role) {
    throw new AppError(`Access denied to this ${resourceLabel}`, 403, "WORKSPACE_FORBIDDEN");
  }
  if (role === "VIEWER") {
    throw new AppError(
      `Read-only VIEWER role cannot create or modify ${resourceLabel}`,
      403,
      "INSUFFICIENT_ROLE"
    );
  }
  return role;
}

/**
 * Enforces OWNER/ADMIN authorization for destructive mutations, optionally allowing
 * a non-VIEWER creator (MEMBER) to delete their own created artifact.
 */
export function assertDestructiveWorkspacePermission({
  workspace,
  userId,
  creatorId = null,
  allowCreator = true,
  resourceLabel = "resource",
}) {
  const role = resolveWorkspaceRole(workspace, userId);
  if (!role) {
    throw new AppError(`Access denied to this ${resourceLabel}`, 403, "WORKSPACE_FORBIDDEN");
  }

  if (role === "VIEWER") {
    throw new AppError(
      `Read-only VIEWER role cannot delete ${resourceLabel}`,
      403,
      "INSUFFICIENT_ROLE"
    );
  }

  if (role === "OWNER" || role === "ADMIN") {
    return role;
  }

  if (allowCreator && role === "MEMBER" && creatorId && creatorId === userId) {
    return role;
  }

  throw new AppError(
    `Insufficient permissions: only workspace OWNER, ADMIN${allowCreator ? ", or resource creator" : ""} can delete this ${resourceLabel}`,
    403,
    "INSUFFICIENT_ROLE"
  );
}
