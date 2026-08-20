#!/bin/sh
set -eu

REPOSITORY_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PLUGIN_ROOT=$REPOSITORY_ROOT/plugins/wayfinder
TEMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/wayfinder-mcp-wrapper-test.XXXXXX")
DEBUG_DIR=$TEMP_ROOT/debug
INSTALL_ROOT=$TEMP_ROOT/cache/personal/wayfinder/0.1.0
trap 'rm -rf "$TEMP_ROOT"' EXIT INT TERM

node "$REPOSITORY_ROOT/scripts/build-codex-plugin.mjs" >/dev/null
mkdir -p "$(dirname "$INSTALL_ROOT")"
cp -R "$PLUGIN_ROOT" "$INSTALL_ROOT"

INPUT=$(cat <<'JSONL'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"wrapper-test","version":"1"}}}
{"jsonrpc":"2.0","method":"initialized","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
JSONL
)
OUTPUT=$(printf '%s\n' "$INPUT" | WAYFINDER_MCP_DEBUG_DIR="$DEBUG_DIR" /bin/sh "$INSTALL_ROOT/server/launch-wayfinder-mcp.sh")

printf '%s\n' "$OUTPUT" | grep -q '"id":1'
printf '%s\n' "$OUTPUT" | grep -q '"id":2'
grep -q 'process started' "$DEBUG_DIR/launch.log"
grep -q 'server entry reached' "$DEBUG_DIR/server.log"
grep -q 'initialize request received' "$DEBUG_DIR/server.log"
grep -q 'initialize response written' "$DEBUG_DIR/server.log"
grep -q 'initialized notification received' "$DEBUG_DIR/server.log"
grep -q 'tools/list received' "$DEBUG_DIR/server.log"
grep -q 'tools/list response written' "$DEBUG_DIR/server.log"
grep -q 'process exit' "$DEBUG_DIR/server.log"

printf 'Codex plugin wrapper smoke test passed\n'
