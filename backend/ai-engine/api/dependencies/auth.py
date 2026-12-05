"""ResearchForge AI Engine - Internal Service Authentication Dependency.

Secures internal FastAPI execution endpoints called by the Node.js backend.
"""

import hmac
from fastapi import Header, HTTPException, status
from config.settings import get_settings


def _constant_time_matches(provided: str | None, expected: str) -> bool:
    """Compares secrets in constant time without leaking length or throwing on malformed input."""
    if not provided or not expected:
        return False
    try:
        return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))
    except (UnicodeEncodeError, AttributeError):
        return False


async def verify_internal_service_key(
    x_internal_service_key: str | None = Header(default=None, alias="X-Internal-Service-Key"),
):
    """Verifies that the caller possesses the shared internal service secret (or rotation next secret)."""
    settings = get_settings()
    expected_secret = settings.INTERNAL_SERVICE_SECRET
    next_secret = (settings.INTERNAL_SERVICE_SECRET_NEXT or "").strip()

    is_valid = _constant_time_matches(x_internal_service_key, expected_secret)
    if not is_valid and next_secret:
        is_valid = _constant_time_matches(x_internal_service_key, next_secret)

    if not is_valid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: Invalid or missing internal service credentials.",
        )
    return True

