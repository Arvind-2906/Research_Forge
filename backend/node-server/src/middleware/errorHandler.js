import { logger } from "../utils/logger.js";
import { sanitizeSecrets } from "../utils/security.js";

/**
 * Custom application error class
 */
export class AppError extends Error {
  constructor(message, statusCode = 500, code = "INTERNAL_ERROR", details = null) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Centralized Express Error Handling Middleware
 */
export function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || (err.status ? Number(err.status) : 500);
  let code = err.code || "INTERNAL_ERROR";
  let rawMessage = err.message || "An unexpected internal server error occurred";
  let details = err.details;

  if (err?.name === "ZodError" && Array.isArray(err.errors)) {
    statusCode = 400;
    code = "VALIDATION_ERROR";
    rawMessage = "Request validation failed";
    details = err.errors.map((issue) => ({
      path: Array.isArray(issue.path) ? issue.path.join(".") : "",
      message: issue.message,
    }));
  }

  const isProduction = process.env.NODE_ENV === "production";
  const isOperationalAppError = err instanceof AppError;
  const logMessage = sanitizeSecrets(rawMessage);

  logger.error(`[${req.method}] ${req.url} -> ${statusCode} ${logMessage}`, {
    code,
    statusCode,
    path: req.originalUrl,
    method: req.method,
    stack: process.env.NODE_ENV === "development" ? sanitizeSecrets(err.stack) : undefined,
  });

  const hideInternalDetails = isProduction && statusCode >= 500 && !isOperationalAppError;
  const clientMessage = hideInternalDetails
    ? "An unexpected internal server error occurred"
    : logMessage;
  const sanitizedDetails =
    !hideInternalDetails && details ? sanitizeSecrets(details) : undefined;

  res.status(statusCode).json({
    success: false,
    error: {
      message: clientMessage,
      code: hideInternalDetails ? "INTERNAL_ERROR" : code,
      ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
    },
    timestamp: new Date().toISOString(),
  });
}

