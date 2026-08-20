import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function serverDiagnostic(message) {
	try {
		const directory = process.env.WAYFINDER_MCP_DEBUG_DIR ?? "/tmp/wayfinder-mcp-debug";
		mkdirSync(directory, { recursive: true });
		appendFileSync(join(directory, "server.log"), `${new Date().toISOString()} ${message}\n`);
	} catch { /* Diagnostics must never prevent MCP startup. */ }
}

serverDiagnostic(`server entry reached pid=${process.pid} cwd=${process.cwd()}`);
const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const coreRoot = process.env.WAYFINDER_CORE_ROOT ?? join(pluginRoot, "server", "wayfinder-core");
const { runWayfinderMcpServer } = await import(pathToFileURL(join(coreRoot, "mcp", "wayfinder-server.js")).href);
await runWayfinderMcpServer();
