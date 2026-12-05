"""ResearchForge AI Engine - Structured Logger.

Provides standardized logging formats with level control and context metadata.
"""

import json
import logging
import re
import sys
from datetime import datetime, timezone

# Sensitive keys to sanitize from log records
REDACTED_KEYS = {
    "password",
    "token",
    "secret",
    "apikey",
    "api_key",
    "authorization",
    "client_secret",
    "cookie",
}

_BEARER_RE = re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
_DB_URL_CREDS_RE = re.compile(r"((?:postgres|postgresql|redis|rediss)://[^:/\s]+:)[^@\s]+(@)", re.IGNORECASE)


def sanitize_log_text(text: str) -> str:
    if not isinstance(text, str):
        return str(text)
    scrubbed = _BEARER_RE.sub(r"\1[REDACTED]", text)
    scrubbed = _DB_URL_CREDS_RE.sub(r"\1[REDACTED]\2", scrubbed)
    return scrubbed


def sanitize_dict(data: dict, depth: int = 0) -> dict:
    if depth > 4:
        return data
    sanitized = {}
    for k, v in data.items():
        lower_k = k.lower()
        if (
            lower_k in REDACTED_KEYS
            or "secret" in lower_k
            or "password" in lower_k
            or "token" in lower_k
            or "apikey" in lower_k
            or "api_key" in lower_k
        ):
            sanitized[k] = "[REDACTED]"
        elif isinstance(v, dict):
            sanitized[k] = sanitize_dict(v, depth + 1)
        elif isinstance(v, str):
            sanitized[k] = sanitize_log_text(v)
        else:
            sanitized[k] = v
    return sanitized


class JSONFormatter(logging.Formatter):
    """Formats log records as structured JSON."""

    def format(self, record: logging.LogRecord) -> str:
        log_obj = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "service": "ai-engine",
            "level": record.levelname,
            "message": sanitize_log_text(record.getMessage()),
            "logger": record.name,
        }
        if hasattr(record, "meta") and isinstance(record.meta, dict):
            log_obj["meta"] = sanitize_dict(record.meta)
        if record.exc_info:
            log_obj["exception"] = sanitize_log_text(self.formatException(record.exc_info))
        return json.dumps(log_obj)


def setup_logger(name: str = "ai_engine") -> logging.Logger:
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(JSONFormatter())
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    return logger


logger = setup_logger()

