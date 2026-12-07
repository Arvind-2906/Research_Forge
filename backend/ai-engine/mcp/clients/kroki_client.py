"""ResearchForge AI Engine - Kroki Diagram MCP Client.

Renders architecture, flowchart, sequence, timeline, and C4 diagrams via
Kroki's free public hosted API (https://kroki.io) without Docker.
"""

import base64
import time
from typing import Any, Dict, List
from urllib.parse import urlparse

import httpx

from config.settings import get_settings
from mcp.clients.base_client import BaseMCPClient
from schemas.mcp import MCPToolDefinition, MCPToolResult
from utils.logger import logger
from utils.security import is_safe_url

SUPPORTED_DIAGRAM_TYPES = (
    "mermaid",
    "d2",
    "plantuml",
    "c4plantuml",
    "graphviz",
    "blockdiag",
)
SUPPORTED_FORMATS = ("png", "svg")
MAX_DIAGRAM_SOURCE_CHARS = 20000
MAX_KROKI_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MB cap
PNG_MAGIC_HEADER = b"\x89PNG\r\n\x1a\n"


class KrokiMCPClient(BaseMCPClient):
    """MCP client for rendering technical architecture & workflow diagrams via Kroki."""

    def __init__(self, endpoint: str | None = None, transport: str = "STREAMABLE_HTTP"):
        settings = get_settings()
        base_url = (endpoint or settings.KROKI_BASE_URL or "https://kroki.io").strip().rstrip("/")
        super().__init__(name="kroki", endpoint=base_url, transport=transport)
        self.settings = settings
        self.enabled = bool(getattr(settings, "KROKI_ENABLED", True))
        self._tools = [
            MCPToolDefinition(
                name="kroki_render_diagram",
                description=(
                    "Renders Mermaid, D2, PlantUML, C4, Graphviz, or BlockDiag source code into a "
                    "validated PNG or SVG image via Kroki."
                ),
                input_schema={
                    "type": "object",
                    "properties": {
                        "diagram_type": {
                            "type": "string",
                            "enum": list(SUPPORTED_DIAGRAM_TYPES),
                            "default": "mermaid",
                            "description": "Diagram syntax engine (mermaid, d2, plantuml, c4plantuml, graphviz, blockdiag).",
                        },
                        "diagram_source": {
                            "type": "string",
                            "description": "Valid diagram source text to render.",
                        },
                        "output_format": {
                            "type": "string",
                            "enum": list(SUPPORTED_FORMATS),
                            "default": "png",
                            "description": "Output image format ('png' recommended for web + PDF/DOCX export).",
                        },
                    },
                    "required": ["diagram_source"],
                },
                provider="kroki",
                requires_approval=False,
                read_only=True,
            ),
        ]

    async def connect(self) -> bool:
        if not self.enabled:
            self._last_error = "Kroki diagram rendering is disabled."
            self._connected = False
            return False
        parsed = urlparse(self.endpoint)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            self._last_error = "Invalid KROKI_BASE_URL configuration."
            self._connected = False
            return False
        self._connected = True
        return True

    async def disconnect(self) -> None:
        self._connected = False

    async def list_tools(self) -> List[MCPToolDefinition]:
        return self._tools

    async def call_tool(self, tool_name: str, arguments: Dict[str, Any]) -> MCPToolResult:
        if tool_name != "kroki_render_diagram":
            return MCPToolResult(success=False, error=f"Unknown Kroki tool: {tool_name}")

        if not self.enabled:
            return MCPToolResult(success=False, error="Kroki diagram rendering is disabled.")

        diagram_type = str(arguments.get("diagram_type") or "mermaid").strip().lower()
        output_format = str(arguments.get("output_format") or "png").strip().lower()
        diagram_source = arguments.get("diagram_source")

        if diagram_type not in SUPPORTED_DIAGRAM_TYPES:
            return MCPToolResult(success=False, error=f"Unsupported diagram_type '{diagram_type}'.")
        if output_format not in SUPPORTED_FORMATS:
            return MCPToolResult(success=False, error=f"Unsupported output_format '{output_format}'.")
        if not isinstance(diagram_source, str) or not diagram_source.strip():
            return MCPToolResult(success=False, error="Missing required parameter: diagram_source")
        if len(diagram_source) > MAX_DIAGRAM_SOURCE_CHARS:
            return MCPToolResult(
                success=False,
                error=f"diagram_source exceeds max length ({MAX_DIAGRAM_SOURCE_CHARS} chars).",
            )

        target_url = f"{self.endpoint}/{diagram_type}/{output_format}"
        if not is_safe_url(target_url):
            logger.warning(f"[KrokiMCPClient] Blocked unsafe Kroki endpoint URL: {target_url}")
            return MCPToolResult(success=False, error="Blocked unsafe Kroki endpoint URL.")

        start_time = time.perf_counter()
        try:
            timeout = httpx.Timeout(20.0, connect=8.0, read=15.0)
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, verify=True) as client:
                resp = await client.post(
                    target_url,
                    json={"diagram_source": diagram_source},
                    headers={
                        "Accept": "image/png" if output_format == "png" else "image/svg+xml",
                        "User-Agent": "ResearchForge-AIEngine/1.0",
                    },
                )

            if resp.status_code != 200:
                err_detail = (resp.text or "").strip()[:300]
                return MCPToolResult(
                    success=False,
                    error=f"Kroki render failed (HTTP {resp.status_code}): {err_detail or 'syntax error'}",
                    execution_time_ms=int((time.perf_counter() - start_time) * 1000),
                )

            raw_bytes = resp.content or b""
            if not raw_bytes or len(raw_bytes) > MAX_KROKI_RESPONSE_BYTES:
                return MCPToolResult(
                    success=False,
                    error="Kroki returned an empty or oversized image payload.",
                    execution_time_ms=int((time.perf_counter() - start_time) * 1000),
                )

            if output_format == "png":
                if not raw_bytes.startswith(PNG_MAGIC_HEADER):
                    return MCPToolResult(
                        success=False,
                        error="Kroki response did not contain valid PNG image bytes.",
                        execution_time_ms=int((time.perf_counter() - start_time) * 1000),
                    )
                mime_type = "image/png"
            else:
                decoded_svg = raw_bytes.decode("utf-8", errors="ignore").lower()
                if "<svg" not in decoded_svg:
                    return MCPToolResult(
                        success=False,
                        error="Kroki response did not contain valid SVG markup.",
                        execution_time_ms=int((time.perf_counter() - start_time) * 1000),
                    )
                mime_type = "image/svg+xml"

            encoded = base64.b64encode(raw_bytes).decode("ascii")
            data_uri = f"data:{mime_type};base64,{encoded}"
            latency_ms = int((time.perf_counter() - start_time) * 1000)

            return MCPToolResult(
                success=True,
                data={
                    "diagram_type": diagram_type,
                    "output_format": output_format,
                    "mime_type": mime_type,
                    "byte_size": len(raw_bytes),
                    "data_uri": data_uri,
                },
                execution_time_ms=latency_ms,
            )
        except Exception as exc:
            logger.warning(f"[KrokiMCPClient] Error calling Kroki API: {exc}")
            return MCPToolResult(
                success=False,
                error=f"Kroki request failed: {type(exc).__name__}",
                execution_time_ms=int((time.perf_counter() - start_time) * 1000),
            )
