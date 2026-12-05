import fs from "fs";
import path from "path";
import { prisma } from "./prisma.js";
import { AppError } from "../middleware/errorHandler.js";
import { getPaginationParams, formatPaginatedResponse } from "../utils/pagination.js";
import { AIEngineClient } from "./aiEngineClient.js";
import { logger } from "../utils/logger.js";
import { assertDestructiveWorkspacePermission, assertWriteWorkspacePermission } from "../utils/rbac.js";

export class ReportService {
  static sanitizeExportFilename(rawName, fallback = "report.bin") {
    if (!rawName || typeof rawName !== "string") return fallback;
    const base = path.posix.basename(rawName.replace(/\\/g, "/"));
    const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+|[._]+$/g, "");
    if (!cleaned || cleaned.includes("..")) return fallback;
    return cleaned;
  }

  static _isPathInsideRoot(candidatePath, rootPath) {
    const rel = path.relative(rootPath, candidatePath);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  static _getAllowedExportRoots() {
    return [
      path.resolve(process.cwd(), "storage/exports"),
      path.resolve(process.cwd(), "../ai-engine/storage/exports"),
    ];
  }

  static resolveContainedExportPath(storageKey, safeFileName) {
    const allowedRoots = this._getAllowedExportRoots();
    const isWithinAnyRoot = (targetPath) =>
      allowedRoots.some((root) => this._isPathInsideRoot(targetPath, root));

    if (storageKey) {
      if (typeof storageKey !== "string" || storageKey.includes("\0")) {
        throw new AppError("Invalid export storage path", 403, "EXPORT_PATH_FORBIDDEN");
      }
      if (/(^|[\\/])\.\.([\\/]|$)/.test(storageKey)) {
        throw new AppError("Invalid export storage path", 403, "EXPORT_PATH_FORBIDDEN");
      }

      const candidates = path.isAbsolute(storageKey)
        ? [path.resolve(storageKey)]
        : [
            path.resolve(process.cwd(), storageKey),
            path.resolve(process.cwd(), "../ai-engine", storageKey),
            ...allowedRoots.map((root) => path.resolve(root, storageKey)),
          ];

      const containedCandidates = candidates.filter((p) => isWithinAnyRoot(p));
      if (containedCandidates.length === 0) {
        // Permit cross-container absolute export paths only when strictly ending at storage/exports/<filename>
        const normalizedPosix = storageKey.replace(/\\/g, "/");
        if (!/\/storage\/exports\/[^/]+$/.test(normalizedPosix)) {
          throw new AppError("Invalid export storage path", 403, "EXPORT_PATH_FORBIDDEN");
        }
      }

      for (const candidate of containedCandidates) {
        if (fs.existsSync(candidate)) {
          const realCandidate = fs.realpathSync(candidate);
          const realRoots = allowedRoots.map((r) => (fs.existsSync(r) ? fs.realpathSync(r) : r));
          if (!realRoots.some((root) => this._isPathInsideRoot(realCandidate, root))) {
            throw new AppError("Invalid export storage path", 403, "EXPORT_PATH_FORBIDDEN");
          }
          return realCandidate;
        }
      }
    }

    for (const root of allowedRoots) {
      const candidate = path.resolve(root, safeFileName);
      if (this._isPathInsideRoot(candidate, root) && fs.existsSync(candidate)) {
        const realCandidate = fs.realpathSync(candidate);
        const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
        if (this._isPathInsideRoot(realCandidate, realRoot)) {
          return realCandidate;
        }
      }
    }

    return null;
  }

  /**
   * Helper to ensure user has access to a report's workspace
   */
  static async validateReportAccess(reportId, userId) {
    const report = await prisma.researchReport.findFirst({
      where: {
        OR: [{ id: reportId }, { runId: reportId }],
      },
      include: {
        run: {
          include: {
            project: {
              include: {
                workspace: {
                  include: { members: { where: { userId } } },
                },
              },
            },
          },
        },
      },
    });

    if (!report) {
      throw new AppError("Research report not found", 404, "REPORT_NOT_FOUND");
    }

    const ws = report.run.project.workspace;
    const isOwner = ws.ownerId === userId;
    const isMember = ws.members.length > 0;

    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this report", 403, "REPORT_FORBIDDEN");
    }

    return { report, workspace: ws };
  }

  /**
   * Lists all reports accessible to user with pagination (sequential queries for Neon pooler)
   */
  static async listReports(userId, query) {
    const { page, limit, skip, sortBy, sortOrder } = getPaginationParams(query);

    const where = {
      run: {
        project: {
          workspace: {
            OR: [{ ownerId: userId }, { members: { some: { userId } } }],
          },
          ...(query.projectId ? { id: query.projectId } : {}),
        },
      },
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { title: { contains: query.search, mode: "insensitive" } } : {}),
    };

    // Sequential queries to prevent Neon PgBouncer connection drops
    const total = await prisma.researchReport.count({ where });
    const reports = await prisma.researchReport.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        run: {
          select: {
            id: true,
            question: true,
            project: { select: { id: true, title: true } },
          },
        },
        _count: {
          select: { citations: true, exports: true },
        },
      },
    });

    return formatPaginatedResponse(reports, total, page, limit);
  }

  /**
   * Retrieves detailed report by ID
   */
  static async getReportById(reportId, userId) {
    const { report } = await this.validateReportAccess(reportId, userId);

    const fullReport = await prisma.researchReport.findUnique({
      where: { id: report.id },
      include: {
        run: {
          select: {
            id: true,
            question: true,
            status: true,
            project: { select: { id: true, title: true, workspaceId: true } },
          },
        },
        citations: {
          include: {
            evidence: {
              select: {
                id: true,
                supportingQuote: true,
                confidence: true,
                snapshot: {
                  select: {
                    source: { select: { url: true, title: true } },
                  },
                },
              },
            },
            claim: {
              select: { id: true, claim: true, status: true },
            },
          },
          orderBy: { citationNumber: "asc" },
        },
        exports: {
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!fullReport) return null;
    return {
      ...fullReport,
      exports: (fullReport.exports || []).map((ex) => ({
        ...ex,
        fileSize: ex.fileSize != null ? Number(ex.fileSize) : null,
      })),
    };
  }

  /**
   * Updates report title or markdown content
   */
  static async updateReport(reportId, userId, data) {
    const { workspace } = await this.validateReportAccess(reportId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "report" });

    return prisma.researchReport.update({
      where: { id: reportId },
      data: {
        ...(data.title ? { title: data.title } : {}),
        ...(data.contentMarkdown ? { contentMarkdown: data.contentMarkdown } : {}),
        ...(data.executiveSummary !== undefined ? { executiveSummary: data.executiveSummary } : {}),
        ...(data.status ? { status: data.status } : {}),
      },
    });
  }

  /**
   * Deletes a report (OWNER, ADMIN, or parent run creator; VIEWER denied)
   */
  static async deleteReport(reportId, userId) {
    const { report, workspace } = await this.validateReportAccess(reportId, userId);
    assertDestructiveWorkspacePermission({
      workspace,
      userId,
      creatorId: report.run?.requestedById || null,
      allowCreator: true,
      resourceLabel: "report",
    });

    await prisma.researchReport.delete({
      where: { id: report.id },
    });

    return { success: true, message: "Report deleted successfully" };
  }

  /**
   * Retrieves citations for a report
   */
  static async getReportCitations(reportId, userId) {
    await this.validateReportAccess(reportId, userId);

    return prisma.reportCitation.findMany({
      where: { reportId },
      include: {
        claim: { select: { id: true, claim: true, status: true } },
        evidence: {
          select: {
            id: true,
            supportingQuote: true,
            confidence: true,
            snapshot: {
              include: { source: { select: { id: true, title: true, url: true } } },
            },
          },
        },
      },
      orderBy: { citationNumber: "asc" },
    });
  }

  /**
   * Adds a new citation to a report
   */
  static async addCitation(reportId, userId, data) {
    const { workspace } = await this.validateReportAccess(reportId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "report citation" });

    let citationNumber = data.citationNumber;
    if (!citationNumber) {
      const highest = await prisma.reportCitation.findFirst({
        where: { reportId },
        orderBy: { citationNumber: "desc" },
      });
      citationNumber = (highest?.citationNumber || 0) + 1;
    }

    return prisma.reportCitation.create({
      data: {
        reportId,
        citationNumber,
        locator: data.locator,
        anchor: data.anchor,
        citationText: data.citationText,
        claimId: data.claimId,
        evidenceId: data.evidenceId,
      },
      include: {
        claim: { select: { id: true, claim: true, status: true } },
        evidence: { select: { id: true, supportingQuote: true } },
      },
    });
  }

  /**
   * Deletes a citation from a report
   */
  static async deleteCitation(reportId, citationId, userId) {
    const { workspace } = await this.validateReportAccess(reportId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "report citation" });

    const citation = await prisma.reportCitation.findFirst({
      where: { id: citationId, reportId },
    });

    if (!citation) {
      throw new AppError("Citation not found on this report", 404, "CITATION_NOT_FOUND");
    }

    await prisma.reportCitation.delete({
      where: { id: citationId },
    });

    return { success: true, message: "Citation deleted successfully" };
  }

  /**
   * Generates or queues an export for a report (PDF, DOCX, MARKDOWN, HTML)
   */
  static async createExport(reportId, userId, format) {
    const { report, workspace } = await this.validateReportAccess(reportId, userId);
    assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "report export" });
    const resolvedReportId = report.id;

    const validFormats = ["PDF", "DOCX", "MARKDOWN", "HTML"];
    const fmt = format.toUpperCase() === "MD" ? "MARKDOWN" : format.toUpperCase();
    if (!validFormats.includes(fmt)) {
      throw new AppError(
        `Invalid export format. Allowed: ${validFormats.join(", ")}`,
        400,
        "INVALID_FORMAT"
      );
    }

    // Attempt AI Engine export generation
    let aiEngineError = null;
    try {
      const response = await AIEngineClient.post("/api/v1/reports/export", {
        report_id: resolvedReportId,
        format: fmt,
      });

      if (response?.data) {
        return response.data;
      }
    } catch (err) {
      aiEngineError = err.message;
      logger.warn(`[ReportService] AI Engine export failed, fallback to pending Prisma record: ${err.message}`);
    }

    const ext = fmt === "MARKDOWN" ? "md" : fmt.toLowerCase();
    // Fallback: create pending export record in Prisma
    const reportExport = await prisma.reportExport.create({
      data: {
        reportId: resolvedReportId,
        format: fmt,
        status: "PENDING",
        fileName: `${resolvedReportId}.${ext}`,
      },
    });

    return {
      ...reportExport,
      fileSize: reportExport.fileSize != null ? Number(reportExport.fileSize) : null,
      ...(aiEngineError ? { errorMessage: aiEngineError } : {}),
    };
  }

  /**
   * Retrieves all exports for a report
   */
  static async getReportExports(reportId, userId) {
    const { report } = await this.validateReportAccess(reportId, userId);

    const rows = await prisma.reportExport.findMany({
      where: { reportId: report.id },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((ex) => ({
      ...ex,
      fileSize: ex.fileSize != null ? Number(ex.fileSize) : null,
    }));
  }

  /**
   * Retrieves export for download (local disk resolution or AI Engine stream proxy)
   */
  static async downloadExport(exportId, userId) {
    const exportRecord = await prisma.reportExport.findUnique({
      where: { id: exportId },
      include: {
        report: {
          include: {
            run: {
              include: {
                project: {
                  include: {
                    workspace: {
                      include: { members: { where: { userId } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!exportRecord) {
      throw new AppError("Export record not found", 404, "EXPORT_NOT_FOUND");
    }

    const ws = exportRecord.report.run.project.workspace;
    const isOwner = ws.ownerId === userId;
    const isMember = ws.members.length > 0;
    if (!isOwner && !isMember) {
      throw new AppError("Access denied to this export", 403, "EXPORT_FORBIDDEN");
    }

    const ext = exportRecord.format === "MARKDOWN" ? "md" : exportRecord.format.toLowerCase();
    const fileName = this.sanitizeExportFilename(exportRecord.fileName, `report.${ext}`);

    const filePath = this.resolveContainedExportPath(exportRecord.storageKey, fileName);
    if (filePath) {
      return {
        filePath,
        fileName,
        format: exportRecord.format,
      };
    }

    // Proxy download directly from AI Engine if file resides on AI Engine container/service
    try {
      const res = await fetch(
        `${AIEngineClient.baseURL}/api/v1/reports/export/${encodeURIComponent(exportId)}/download`,
        { headers: AIEngineClient.defaultHeaders }
      );
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        return {
          buffer: Buffer.from(arrayBuf),
          contentType: res.headers.get("content-type") || "application/octet-stream",
          fileName,
          format: exportRecord.format,
        };
      }
    } catch (err) {
      logger.warn(`[ReportService] AI Engine export download proxy failed: ${err.message}`);
    }

    throw new AppError("Export file is not available on disk", 404, "EXPORT_FILE_MISSING");
  }

  /**
   * Validates report citations against registered claims and sources
   */
  static async validateCitations(reportId, userId) {
    const { report } = await this.validateReportAccess(reportId, userId);

    try {
      const response = await AIEngineClient.post("/api/v1/reports/validate-citations", {
        report_id: reportId,
      });
      return response.data;
    } catch (err) {
      logger.warn(`[ReportService] AI Engine citation validation fallback: ${err.message}`);

      // Standalone local audit fallback
      const citations = await prisma.reportCitation.findMany({
        where: { reportId },
      });
      const content = report.contentMarkdown || "";
      const matches = content.match(/\[\^?(\d+)\]/g) || [];
      const citedNumbers = new Set(matches.map((m) => parseInt(m.replace(/[^\d]/g, ""), 10)));
      const registeredNumbers = new Set(citations.map((c) => c.citationNumber));

      const missingFromDb = [...citedNumbers].filter((n) => !registeredNumbers.has(n));
      const unusedInContent = [...registeredNumbers].filter((n) => !citedNumbers.has(n));

      return {
        valid: missingFromDb.length === 0,
        coverage_score:
          citedNumbers.size > 0
            ? Math.round((([...citedNumbers].filter((n) => registeredNumbers.has(n)).length) / citedNumbers.size) * 100)
            : 100,
        total_cited_in_text: citedNumbers.size,
        total_registered_citations: citations.length,
        dangling_citations: unusedInContent,
        unsupported_tags: missingFromDb,
        issues: missingFromDb.map((n) => ({
          severity: "WARNING",
          type: "MISSING_CITATION_RECORD",
          message: `Citation [${n}] referenced in text but not registered.`,
        })),
      };
    }
  }
}
