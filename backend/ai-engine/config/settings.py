"""ResearchForge AI Engine - Settings & Configuration.

Loads environment variables with Pydantic validation.
"""

from functools import lru_cache
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    HOST: str = "127.0.0.1"
    PORT: int = 8000
    ENVIRONMENT: str = "development"

    # Database
    DATABASE_URL: str
    REDIS_URL: str = "redis://localhost:6379"

    # Inter-Service Communication
    NODE_BACKEND_URL: str = "http://localhost:5000"
    INTERNAL_SERVICE_SECRET: str = ""
    INTERNAL_SERVICE_SECRET_NEXT: str = ""

    @model_validator(mode="after")
    def validate_internal_secrets(self) -> "Settings":
        self.NODE_BACKEND_URL = (self.NODE_BACKEND_URL or "").strip().rstrip("/")
        secret = (self.INTERNAL_SERVICE_SECRET or "").strip()
        if not secret or len(secret) < 32:
            raise ValueError(
                "INTERNAL_SERVICE_SECRET must be configured via environment with at least 32 characters."
            )
        next_secret = (self.INTERNAL_SERVICE_SECRET_NEXT or "").strip()
        if next_secret and len(next_secret) < 32:
            raise ValueError(
                "INTERNAL_SERVICE_SECRET_NEXT must be at least 32 characters when provided."
            )
        return self

    # LLM & Embedding Models
    GROQ_API_KEY: str = ""
    PRIMARY_REASONING_MODEL: str = "openai/gpt-oss-120b"
    LIGHTWEIGHT_TASK_MODEL: str = "openai/gpt-oss-20b"
    HUGGINGFACE_API_KEY: str = ""
    HF_TOKEN: str = ""
    EMBEDDING_MODEL: str = "BAAI/bge-small-en-v1.5"
    EMBEDDING_DIMENSION: int = 384
    EMBEDDING_BATCH_SIZE: int = 32
    DEFAULT_LLM_TEMPERATURE: float = 0.2
    DEFAULT_LLM_MAX_RETRIES: int = 3
    DEFAULT_LLM_TIMEOUT: float = 60.0

    # Search & Tool APIs
    TAVILY_API_KEY: str = ""
    EXA_API_KEY: str = ""
    FIRECRAWL_API_KEY: str = ""
    GITHUB_CLIENT_ID: str = ""
    GITHUB_CLIENT_SECRET: str = ""

    # Diagram Rendering (Kroki Public Hosted API - No Docker Required)
    KROKI_ENABLED: bool = True
    KROKI_BASE_URL: str = "https://kroki.io"

    @property
    def hf_api_token(self) -> str:
        return self.HF_TOKEN or self.HUGGINGFACE_API_KEY

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache()
def get_settings() -> Settings:
    return Settings()
