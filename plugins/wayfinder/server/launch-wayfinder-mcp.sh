#!/bin/sh

DEBUG_DIR=${WAYFINDER_MCP_DEBUG_DIR:-/tmp/wayfinder-mcp-debug}
if mkdir -p "$DEBUG_DIR" 2>/dev/null; then
	DEBUG_READY=1
else
	DEBUG_READY=0
fi

timestamp() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }
log_launch() {
	if [ "$DEBUG_READY" = 1 ]; then
		printf '%s %s\n' "$(timestamp)" "$*" >>"$DEBUG_DIR/launch.log" 2>/dev/null || :
	fi
}

NODE_COMMAND=$(command -v node 2>/dev/null || :)
if [ -n "$NODE_COMMAND" ]; then
	NODE_EXECUTABLE=$(readlink -f "$NODE_COMMAND" 2>/dev/null || printf '%s' "$NODE_COMMAND")
else
	NODE_EXECUTABLE=
fi

log_launch "process started pid=$$"
log_launch "pwd=$(pwd 2>/dev/null || printf '%s' unknown)"
log_launch "uid=$(id -u 2>/dev/null || printf '%s' unknown) user=$(id -un 2>/dev/null || printf '%s' unknown)"
log_launch "node_command=$NODE_COMMAND"
log_launch "node_executable=$NODE_EXECUTABLE"
log_launch "argv0=$0"
for argument in "$@"; do log_launch "argv=$argument"; done
for variable in PATH HOME PWD CODEX_HOME CODEX_CLI_PATH NODE_PATH NODE_OPTIONS; do
	eval "value=\${$variable-}"
	if [ -n "$value" ]; then log_launch "$variable=$value"; fi
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)
if [ -z "$NODE_EXECUTABLE" ]; then
	log_launch "fatal no node executable resolved"
	exit 127
fi

if [ "$DEBUG_READY" = 1 ]; then
	exec "$NODE_EXECUTABLE" "$SCRIPT_DIR/wayfinder-mcp.mjs" 2>>"$DEBUG_DIR/stderr.log"
else
	exec "$NODE_EXECUTABLE" "$SCRIPT_DIR/wayfinder-mcp.mjs"
fi
