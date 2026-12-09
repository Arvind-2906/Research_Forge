# syntax=docker/dockerfile:1

FROM python:3.12-slim AS builder
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends gcc build-essential && \
    rm -rf /var/lib/apt/lists/* && \
    python -m venv /opt/venv

ENV PATH="/opt/venv/bin:$PATH"
COPY requirements.txt ./
RUN grep -vE '^(pytest|pytest-asyncio|httpx-sse)' requirements.txt > /tmp/requirements.prod.txt && \
    pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r /tmp/requirements.prod.txt

FROM python:3.12-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -g 1001 appgroup && \
    useradd -u 1001 -g appgroup -m -s /bin/sh appuser && \
    mkdir -p /app/storage/exports /app/.cache/fastembed && \
    chown -R appuser:appgroup /app

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    ENV=production \
    ENVIRONMENT=production \
    HOST=0.0.0.0 \
    PORT=8000 \
    FASTEMBED_CACHE_PATH=/app/.cache/fastembed

COPY --from=builder /opt/venv /opt/venv
COPY --chown=appuser:appgroup main.py ./
COPY --chown=appuser:appgroup api ./api
COPY --chown=appuser:appgroup agents ./agents
COPY --chown=appuser:appgroup config ./config
COPY --chown=appuser:appgroup database ./database
COPY --chown=appuser:appgroup embeddings ./embeddings
COPY --chown=appuser:appgroup graph ./graph
COPY --chown=appuser:appgroup mcp ./mcp
COPY --chown=appuser:appgroup rag ./rag
COPY --chown=appuser:appgroup schemas ./schemas
COPY --chown=appuser:appgroup services ./services
COPY --chown=appuser:appgroup tools ./tools
COPY --chown=appuser:appgroup utils ./utils

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

# Single worker required while ResearchEventBus, _active_tasks, and rate limiter stay in-process
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
