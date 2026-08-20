# MCP process-launch diagnostic

Added a zero-dependency `/bin/sh` launcher for the native Wayfinder Codex plugin. The launcher records bounded process diagnostics to `/tmp/wayfinder-mcp-debug` (or `WAYFINDER_MCP_DEBUG_DIR`), resolves Node to an absolute executable, and preserves stdout exclusively for MCP JSON-RPC. Added best-effort server and initialize/tools-list lifecycle markers, plus installed-artifact wrapper smoke and handshake coverage. No workflow, BRFX, Sextant, Pi, or Codex-hosting behavior changed.
