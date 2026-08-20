import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const coreRoot = process.env.WAYFINDER_CORE_ROOT ?? join(pluginRoot, "server", "wayfinder-core");
const { runWayfinderMcpServer } = await import(pathToFileURL(join(coreRoot, "mcp", "wayfinder-server.js")).href);
await runWayfinderMcpServer();
