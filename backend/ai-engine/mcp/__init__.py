"""ResearchForge AI Engine - MCP Subsystem & SDK Bridge.

Exposes local MCP subsystem modules while bridging to the official third-party
MCP SDK in site-packages.
"""

import os
import sys

_site_packages_mcp = [
    os.path.join(p, "mcp")
    for p in sys.path
    if "site-packages" in p.lower() and os.path.isdir(os.path.join(p, "mcp"))
]

for _p in _site_packages_mcp:
    if _p not in __path__:
        __path__.append(_p)

if _site_packages_mcp:
    try:
        from .client.session import ClientSession
        from .client.session_group import ClientSessionGroup
        from .client.stdio import StdioServerParameters, stdio_client
        from .server.session import ServerSession
        from .server.stdio import stdio_server
        from .shared.exceptions import McpError
        from . import types
    except ImportError:
        pass
