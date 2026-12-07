import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { emailService } from "./emailService.js";

export class WorkspaceService {
  /**
   * Retrieves or automatically creates a default workspace and project for the user
   */
  static async getOrCreateDefaultWorkspace(userId) {
    let ws = await prisma.workspace.findFirst({
      where: {
        OR: [{ ownerId: userId }, { members: { some: { userId } } }],
      },
      include: {
        owner: {
          select: { id: true, name: true, email: true, image: true },
        },
        members: {
          where: { userId },
          select: { role: true },
        },
        _count: {
          select: {
            members: true,
            projects: true,
            documents: true,
          },
        },
      },
    });

    if (!ws) {
      const createdWs = await prisma.$transaction(async (tx) => {
        const newWs = await tx.workspace.create({
          data: {
            name: "Quantum & AI Systems Lab",
            description: "Primary workspace for autonomous research swarms and knowledge synthesis.",
            ownerId: userId,
          },
        });

        await tx.workspaceMember.create({
          data: {
            workspaceId: newWs.id,
            userId,
            role: "OWNER",
          },
        });

        await tx.researchProject.create({
          data: {
            title: "Primary Research & Synthesis",
            description: "Default workspace research project",
            status: "ACTIVE",
            workspaceId: newWs.id,
            createdById: userId,
          },
        });

        return newWs;
      });

      ws = await prisma.workspace.findUnique({
        where: { id: createdWs.id },
        include: {
          owner: {
            select: { id: true, name: true, email: true, image: true },
          },
          _count: {
            select: {
              members: true,
              projects: true,
              documents: true,
            },
          },
        },
      });
    }

    return ws;
  }

  /**
   * Lists all workspaces where the user is an owner or a member
   */
  static async listWorkspaces(userId) {
    let workspaces = await prisma.workspace.findMany({
      where: {
        OR: [
          { ownerId: userId },
          { members: { some: { userId } } },
        ],
      },
      include: {
        owner: {
          select: { id: true, name: true, email: true, image: true },
        },
        members: {
          where: { userId },
          select: { role: true },
        },
        _count: {
          select: {
            members: true,
            projects: true,
            documents: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    if (workspaces.length === 0) {
      const defaultWs = await this.getOrCreateDefaultWorkspace(userId);
      workspaces = [defaultWs];
    }

    return workspaces.map((ws) => ({
      ...ws,
      currentUserRole: ws.ownerId === userId ? "OWNER" : ws.members?.[0]?.role || "MEMBER",
    }));
  }

  /**
   * Creates a new workspace and sets the creator as OWNER
   */
  static async createWorkspace(userId, data) {
    const workspace = await prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({
        data: {
          name: data.name,
          description: data.description,
          settings: data.settings || {},
          ownerId: userId,
        },
      });

      // Automatically add creator as an OWNER member
      await tx.workspaceMember.create({
        data: {
          workspaceId: ws.id,
          userId,
          role: "OWNER",
        },
      });

      return ws;
    });

    return workspace;
  }

  /**
   * Retrieves workspace details by ID
   */
  static async getWorkspaceById(workspaceId, userId) {
    if (!workspaceId || workspaceId === "ws_default_01") {
      return this.getOrCreateDefaultWorkspace(userId);
    }

    let workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        owner: {
          select: { id: true, name: true, email: true, image: true },
        },
        members: {
          include: {
            user: {
              select: { id: true, name: true, email: true, image: true },
            },
          },
        },
        _count: {
          select: {
            projects: true,
            documents: true,
            sources: true,
            memories: true,
          },
        },
      },
    });

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    const isMember =
      workspace.ownerId === userId ||
      workspace.members.some((m) => m.userId === userId);

    if (!isMember) {
      throw new AppError("Access denied to this workspace", 403, "WORKSPACE_FORBIDDEN");
    }

    return workspace;
  }

  /**
   * Updates workspace settings (Requires OWNER or ADMIN)
   */
  static async updateWorkspace(workspaceId, userId, data) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        members: { where: { userId } },
      },
    });

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    const isOwner = workspace.ownerId === userId;
    const memberRole = workspace.members[0]?.role;

    if (!isOwner && memberRole !== "ADMIN" && memberRole !== "OWNER") {
      throw new AppError("Only workspace owners or admins can modify settings", 403, "INSUFFICIENT_ROLE");
    }

    const updated = await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.settings ? { settings: data.settings } : {}),
      },
    });

    return updated;
  }

  /**
   * Deletes workspace (Requires OWNER)
   */
  static async deleteWorkspace(workspaceId, userId) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
    });

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    if (workspace.ownerId !== userId) {
      throw new AppError("Only the workspace owner can delete this workspace", 403, "OWNER_ONLY");
    }

    await prisma.workspace.delete({
      where: { id: workspaceId },
    });

    return { success: true, message: "Workspace deleted successfully" };
  }

  /**
   * Lists members of a workspace (ensuring workspace owner is represented)
   */
  static async listMembers(workspaceId) {
    const [workspace, members] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: {
          owner: { select: { id: true, name: true, email: true, image: true } },
        },
      }),
      prisma.workspaceMember.findMany({
        where: { workspaceId },
        include: {
          user: {
            select: { id: true, name: true, email: true, image: true },
          },
        },
        orderBy: { joinedAt: "asc" },
      }),
    ]);

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    const hasOwnerInList = members.some((m) => m.userId === workspace.ownerId);
    if (!hasOwnerInList && workspace.owner) {
      return [
        {
          id: `owner-${workspace.ownerId}`,
          workspaceId,
          userId: workspace.ownerId,
          role: "OWNER",
          joinedAt: workspace.createdAt,
          user: workspace.owner,
        },
        ...members,
      ];
    }

    return members;
  }

  /**
   * Adds or invites a member to a workspace
   */
  static async addMember(workspaceId, inviterId, memberData) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: { members: { where: { userId: inviterId } } },
    });
    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }

    const inviterRole =
      workspace.ownerId === inviterId ? "OWNER" : workspace.members?.[0]?.role;
    const requestedRole = memberData.role || "MEMBER";
    if (requestedRole === "OWNER" && inviterRole !== "OWNER") {
      throw new AppError("Only workspace owners can assign the OWNER role", 403, "OWNER_ONLY");
    }

    let targetUserId = memberData.userId;
    let targetUser = null;

    if (memberData.email) {
      const normalizedEmail = memberData.email.trim().toLowerCase();
      targetUser = await prisma.user.findFirst({
        where: {
          email: { equals: normalizedEmail, mode: "insensitive" },
        },
        select: { id: true, name: true, email: true },
      });
      if (!targetUser) {
        throw new AppError(
          `Only registered users can be invited. No registered user found with email: ${memberData.email}`,
          404,
          "USER_NOT_FOUND"
        );
      }
      targetUserId = targetUser.id;
    } else if (targetUserId) {
      targetUser = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, name: true, email: true },
      });
      if (!targetUser) {
        throw new AppError(
          "Only registered users can be invited. Registered user not found.",
          404,
          "USER_NOT_FOUND"
        );
      }
    } else {
      throw new AppError("A registered user email or userId is required", 400, "MISSING_USER_IDENTIFIER");
    }

    if (targetUserId === workspace.ownerId) {
      throw new AppError("Workspace owner is already a member", 409, "MEMBER_EXISTS");
    }

    // Check if already a member
    const existing = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId,
          userId: targetUserId,
        },
      },
    });

    if (existing) {
      throw new AppError("User is already a member of this workspace", 409, "MEMBER_EXISTS");
    }

    const inviter = await prisma.user.findUnique({
      where: { id: inviterId },
      select: { id: true, name: true, email: true },
    });

    const member = await prisma.workspaceMember.create({
      data: {
        workspaceId,
        userId: targetUserId,
        role: requestedRole,
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
      },
    });

    const emailNotification = await emailService.sendWorkspaceInviteEmail({
      recipientEmail: member.user?.email || targetUser.email,
      recipientName: member.user?.name || targetUser.name,
      workspaceName: workspace.name,
      workspaceId: workspace.id,
      role: requestedRole,
      inviterName: inviter?.name,
      inviterEmail: inviter?.email,
    });

    return {
      ...member,
      emailNotification,
    };
  }

  /**
   * Updates a member's role
   */
  static async updateMemberRole(workspaceId, actorId, memberId, newRole) {
    const [workspace, member] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: { members: { where: { userId: actorId } } },
      }),
      prisma.workspaceMember.findUnique({
        where: { id: memberId },
        include: { workspace: true },
      }),
    ]);

    if (!member || member.workspaceId !== workspaceId) {
      throw new AppError("Workspace member not found", 404, "MEMBER_NOT_FOUND");
    }

    const actorRole =
      workspace?.ownerId === actorId ? "OWNER" : workspace?.members?.[0]?.role;

    if (member.workspace.ownerId === member.userId && newRole !== "OWNER") {
      throw new AppError("Cannot demote the workspace owner", 400, "CANNOT_DEMOTE_OWNER");
    }

    if ((newRole === "OWNER" || member.role === "OWNER") && actorRole !== "OWNER") {
      throw new AppError("Only workspace owners can assign or modify the OWNER role", 403, "OWNER_ONLY");
    }

    const updated = await prisma.workspaceMember.update({
      where: { id: memberId },
      data: { role: newRole },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
      },
    });

    return updated;
  }

  /**
   * Removes a member from a workspace
   */
  static async removeMember(workspaceId, actorId, memberId) {
    const [workspace, member] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        include: { members: { where: { userId: actorId } } },
      }),
      prisma.workspaceMember.findUnique({
        where: { id: memberId },
        include: { workspace: true },
      }),
    ]);

    if (!member || member.workspaceId !== workspaceId) {
      throw new AppError("Workspace member not found", 404, "MEMBER_NOT_FOUND");
    }

    if (member.workspace.ownerId === member.userId) {
      throw new AppError("Cannot remove the workspace owner from their workspace", 400, "CANNOT_REMOVE_OWNER");
    }

    const actorRole =
      workspace?.ownerId === actorId ? "OWNER" : workspace?.members?.[0]?.role;
    if (member.role === "OWNER" && actorRole !== "OWNER") {
      throw new AppError("Only workspace owners can remove another OWNER", 403, "OWNER_ONLY");
    }

    await prisma.workspaceMember.delete({
      where: { id: memberId },
    });

    return { success: true, message: "Member removed successfully" };
  }
}

