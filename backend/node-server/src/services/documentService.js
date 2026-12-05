import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { WorkspaceService } from "./workspaceService.js";
import { KnowledgeGraphService } from "./knowledgeGraphService.js";
import { logger } from "../utils/logger.js";
import { assertDestructiveWorkspacePermission, assertWriteWorkspacePermission } from "../utils/rbac.js";
import {
  sanitizeUploadFilename,
  decodeAndMeasureBase64,
  MAX_DOCUMENT_UPLOAD_BYTES,
} from "../validators/documentValidator.js";

export class DocumentService {
  /**
   * Validates user has access to a document's parent workspace
   */
  static async validateDocumentAccess(documentId, userId) {
    const document = await prisma.documentAsset.findUnique({
      where: { id: documentId },
      include: {
        workspace: {
          include: { members: { where: { userId } } },
        },
      },
    });

    if (!document) {
      throw new AppError("Document not found", 404, "DOCUMENT_NOT_FOUND");
    }

    const ws = document.workspace;
    const isOwner = ws.ownerId === userId;
    const isMember = ws.members.length > 0;

    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this document", 403, "DOCUMENT_FORBIDDEN");
    }

    return { document, workspace: ws };
  }

  /**
   * Registers a newly uploaded document asset
   */
  static async createDocument(userId, data) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: data.workspaceId },
      include: { members: { where: { userId } } },
    });

    if (!workspace) {
      throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
    }
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "document" });

    const created = await prisma.documentAsset.create({
      data: {
        workspaceId: data.workspaceId,
        projectId: data.projectId,
        runId: data.runId,
        fileName: data.fileName,
        originalName: data.originalName,
        mimeType: data.mimeType,
        fileSize: BigInt(data.fileSize),
        storageKey: data.storageKey,
        metadata: data.metadata || {},
        uploadedById: userId,
        status: "UPLOADED",
      },
      include: {
        uploadedBy: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    return {
      ...created,
      fileSize: Number(created.fileSize),
    };
  }

  /**
   * Uploads file bytes/text, creates DocumentAsset, ingests vectors into RAG via AI Engine,
   * and registers a corresponding DOCUMENT node in the Knowledge Graph.
   */
  static async uploadAndIngest(userId, data) {
    let workspace = null;
    let resolvedProjectId = data.projectId || null;
    let resolvedRun = null;

    if (data.runId) {
      resolvedRun = await prisma.researchRun.findUnique({
        where: { id: data.runId },
        include: {
          project: {
            include: {
              workspace: {
                include: { members: { where: { userId } } },
              },
            },
          },
        },
      });
      if (!resolvedRun) {
        throw new AppError("Research run not found", 404, "RUN_NOT_FOUND");
      }
      workspace = resolvedRun.project.workspace;
      resolvedProjectId = resolvedProjectId || resolvedRun.projectId;
    }

    if (!workspace && data.workspaceId && data.workspaceId !== "ws_default_01") {
      workspace = await prisma.workspace.findUnique({
        where: { id: data.workspaceId },
        include: { members: { where: { userId } } },
      });
      if (!workspace) {
        throw new AppError("Workspace not found", 404, "WORKSPACE_NOT_FOUND");
      }
    }
    if (!workspace) {
      workspace = await WorkspaceService.getOrCreateDefaultWorkspace(userId);
    }

    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "document" });

    const sanitizedOriginalName = sanitizeUploadFilename(data.fileName);
    if (!sanitizedOriginalName) {
      throw new AppError("Invalid or unsupported upload filename", 400, "INVALID_FILENAME");
    }

    let resolvedByteSize = data.fileSize || 0;
    if (data.contentBase64) {
      const decoded = decodeAndMeasureBase64(data.contentBase64);
      if (!decoded.valid || decoded.bytes > MAX_DOCUMENT_UPLOAD_BYTES) {
        throw new AppError(
          "Document payload is invalid or exceeds maximum allowed size",
          400,
          "INVALID_DOCUMENT_PAYLOAD"
        );
      }
      resolvedByteSize = decoded.bytes;
    } else if (data.contentText) {
      const textBytes = Buffer.byteLength(data.contentText, "utf8");
      if (textBytes > MAX_DOCUMENT_UPLOAD_BYTES) {
        throw new AppError(
          "Document text exceeds maximum allowed size",
          400,
          "INVALID_DOCUMENT_PAYLOAD"
        );
      }
      resolvedByteSize = textBytes;
    }

    const safeFileName = `${Date.now()}-${sanitizedOriginalName}`;
    const docRecord = await prisma.documentAsset.create({
      data: {
        workspaceId: workspace.id,
        projectId: resolvedProjectId,
        runId: resolvedRun ? resolvedRun.id : null,
        fileName: safeFileName,
        originalName: sanitizedOriginalName,
        mimeType: data.mimeType || "application/octet-stream",
        fileSize: BigInt(resolvedByteSize),
        storageKey: `rag://${workspace.id}/${safeFileName}`,
        metadata: {
          originalSize: resolvedByteSize,
          ...(resolvedRun ? { runId: resolvedRun.id } : {}),
        },
        uploadedById: userId,
        status: "PROCESSING",
      },
    });

    try {
      const ragRes = await AIEngineClient.post("/api/v1/rag/ingest", {
        filename: sanitizedOriginalName,
        content_base64: data.contentBase64,
        content_text: data.contentText,
        workspace_id: workspace.id,
        project_id: resolvedProjectId,
        run_id: resolvedRun ? resolvedRun.id : null,
        mime_type: data.mimeType || null,
      });

      const updated = await prisma.documentAsset.update({
        where: { id: docRecord.id },
        data: {
          status: "PROCESSED",
          metadata: {
            sourceId: ragRes?.source_id,
            snapshotId: ragRes?.snapshot_id,
            totalChunks: ragRes?.total_chunks || 0,
            totalPages: ragRes?.total_pages || 1,
            totalWords: ragRes?.total_words || 0,
            ...(resolvedRun ? { runId: resolvedRun.id } : {}),
          },
        },
        include: {
          uploadedBy: { select: { id: true, name: true, email: true } },
        },
      });

      // Also register a SOURCE node in the workspace Knowledge Graph (and link to run TOPIC if scoped)
      try {
        const nodeMeta = {
          documentId: updated.id,
          sourceId: ragRes?.source_id,
          mimeType: data.mimeType,
          ...(resolvedRun ? { runId: resolvedRun.id } : {}),
        };

        let createdSourceNode = null;
        try {
          const kgResp = await AIEngineClient.post("/api/v1/kg/nodes", {
            workspace_id: workspace.id,
            name: data.fileName.slice(0, 120),
            type: "SOURCE",
            description: `Uploaded Document (${ragRes?.total_chunks || 0} vector chunks indexed, ${ragRes?.total_words || 0} words)`,
            metadata: nodeMeta,
            deduplicate: true,
          });
          createdSourceNode = kgResp?.data || null;
        } catch {
          createdSourceNode = await prisma.knowledgeNode.create({
            data: {
              workspaceId: workspace.id,
              name: data.fileName.slice(0, 120),
              type: "SOURCE",
              description: `Uploaded Document (${ragRes?.total_chunks || 0} vector chunks indexed, ${ragRes?.total_words || 0} words)`,
              metadata: nodeMeta,
            },
          });
        }

        if (resolvedRun && createdSourceNode?.id) {
          const topicName = (resolvedRun.question || "Research Topic").slice(0, 120);
          let topicNode = await prisma.knowledgeNode.findFirst({
            where: {
              workspaceId: workspace.id,
              type: "TOPIC",
              OR: [
                { metadata: { path: ["runId"], equals: resolvedRun.id } },
                { name: { equals: topicName, mode: "insensitive" } },
              ],
            },
          });
          if (!topicNode) {
            topicNode = await prisma.knowledgeNode.create({
              data: {
                workspaceId: workspace.id,
                name: topicName,
                type: "TOPIC",
                description: resolvedRun.question,
                metadata: { runId: resolvedRun.id, projectId: resolvedRun.projectId },
              },
            });
          }

          await prisma.knowledgeEdge.upsert({
            where: {
              sourceNodeId_targetNodeId_relationship: {
                sourceNodeId: topicNode.id,
                targetNodeId: createdSourceNode.id,
                relationship: "REFERENCES",
              },
            },
            update: {},
            create: {
              sourceNodeId: topicNode.id,
              targetNodeId: createdSourceNode.id,
              relationship: "REFERENCES",
              description: "Document uploaded to research Knowledge Base",
            },
          });
        }

        if (createdSourceNode?.id) {
          await KnowledgeGraphService.linkSourceNodeToRelatedNodes(
            workspace.id,
            createdSourceNode,
            ragRes?.title || ""
          );
        }
      } catch (kgErr) {
        logger.debug(`[DocumentService] Non-fatal KG node registration: ${kgErr.message}`);
      }

      return {
        ...updated,
        fileSize: Number(updated.fileSize),
      };
    } catch (err) {
      logger.warn(`[DocumentService] RAG ingestion error for ${data.fileName}: ${err.message}`);
      const failed = await prisma.documentAsset.update({
        where: { id: docRecord.id },
        data: {
          status: "FAILED",
          metadata: { error: err.message },
        },
      });
      throw new AppError(
        `Document uploaded but indexing failed: ${err.message}`,
        502,
        "DOCUMENT_INGEST_FAILED",
        { documentId: failed.id }
      );
    }
  }

  /**
   * Lists documents in workspace or project
   */
  static async listDocuments(userId, query) {
    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    const where = {
      workspace: {
        OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        ...(query.workspaceId && query.workspaceId !== "ws_default_01" ? { id: query.workspaceId } : {}),
      },
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.runId ? { runId: query.runId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const [total, docs] = await Promise.all([
      prisma.documentAsset.count({ where }),
      prisma.documentAsset.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          uploadedBy: { select: { id: true, name: true, email: true } },
          project: { select: { id: true, title: true } },
        },
      }),
    ]);

    const formatted = docs.map((d) => ({
      ...d,
      fileSize: Number(d.fileSize),
    }));

    return formatPaginatedResponse(formatted, total, page, limit);
  }

  /**
   * Retrieves single document metadata by ID
   */
  static async getDocumentById(documentId, userId) {
    const { document } = await this.validateDocumentAccess(documentId, userId);
    return {
      ...document,
      fileSize: Number(document.fileSize),
    };
  }

  /**
   * Deletes a document record (OWNER, ADMIN, or uploader; VIEWER denied)
   */
  static async deleteDocument(documentId, userId) {
    const { document, workspace } = await this.validateDocumentAccess(documentId, userId);
    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      creatorId: document.uploadedById,
      allowCreator: true,
      resourceLabel: "document",
    });

    await prisma.documentAsset.delete({
      where: { id: documentId },
    });

    return { success: true, message: "Document deleted successfully" };
  }

  /**
   * Triggers processing/parsing of a document
   */
  static async processDocument(documentId, userId) {
    const { workspace } = await this.validateDocumentAccess(documentId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "document" });

    const updated = await prisma.documentAsset.update({
      where: { id: documentId },
      data: {
        status: "PROCESSING",
      },
    });

    return {
      ...updated,
      fileSize: Number(updated.fileSize),
      message: "Document processing queued",
    };
  }

  /**
   * Retrieves document processing status
   */
  static async getDocumentStatus(documentId, userId) {
    const { document } = await this.validateDocumentAccess(documentId, userId);
    return {
      id: document.id,
      fileName: document.fileName,
      status: document.status,
      errorMessage: document.errorMessage,
      processedAt: document.processedAt,
      createdAt: document.createdAt,
    };
  }
}

