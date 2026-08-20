import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const root = process.argv[2] ?? join(process.cwd(), "plugins", "wayfinder");
const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
if (manifest.name !== "wayfinder") throw new Error("plugin name must be wayfinder");
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("plugin version must be semver");
if (manifest.mcpServers !== "./.mcp.json") throw new Error("plugin must point at ./.mcp.json");
const mcp = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"));
if (!mcp.mcpServers?.wayfinder?.command || !mcp.mcpServers.wayfinder.args?.includes("${CODEX_PLUGIN_ROOT}/server/wayfinder-mcp.mjs")) throw new Error("wayfinder MCP server configuration is invalid");
for (const skill of ["wayfinder-audit", "wayfinder-implement", "wayfinder-adr", "wayfinder-amend"]) {
	if (!(await stat(join(root, "skills", skill, "SKILL.md"))).isFile()) throw new Error(`missing ${skill}/SKILL.md`);
}
console.log(`Codex plugin structure valid: ${root}`);
