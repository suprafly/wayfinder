# MCP plugin packaging fix

Removed the installer rewrite that emitted a developer-machine absolute MCP server path. The Codex plugin now ships its bundled Wayfinder MCP runtime and uses a plugin-relative stdio configuration (`node server/wayfinder-mcp.mjs`, `cwd: .`). Added installed-artifact configuration and handshake coverage, and made all Wayfinder skills stop when the required MCP tools are unavailable instead of falling back to direct BRFX/Sextant or source-module execution.
