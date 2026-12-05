"""ResearchForge AI Engine - Pytest Global Fixtures.
"""

import os
import sys
import asyncio
import pytest

from pathlib import Path

# Provide explicit test-only defaults before importing app settings/routes.
os.environ.setdefault("ENV", "test")
os.environ.setdefault("INTERNAL_SERVICE_SECRET", "pytest-only-internal-service-secret-32chars")
if not (Path(__file__).resolve().parent.parent / ".env").exists():
    os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost:5432/test")

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

from database.connection import db


@pytest.fixture(autouse=True)
async def cleanup_db_connections():
    """Ensure database connection pool is cleanly closed at the end of each test."""
    yield
    await db.disconnect()

