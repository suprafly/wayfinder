import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const root = process.argv[2] ?? join(process.cwd(), "plugins", "wayfinder");
const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
if (manifest.name !== "wayfinder") throw new Error("plugin name must be wayfinder");
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("plugin version must be semver");
if (manifest.mcpServers !== "./.mcp.json") throw new Error("plugin must point at ./.mcp.json");
const mcp = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"));
const wayfinderMcp = mcp.mcpServers?.wayfinder;
if (wayfinderMcp?.command !== "/bin/sh" || JSON.stringify(wayfinderMcp.args) !== JSON.stringify(["server/launch-wayfinder-mcp.sh"]) || wayfinderMcp.cwd !== ".") throw new Error("wayfinder MCP server configuration is invalid");
const serializedMcp = JSON.stringify(mcp);
for (const forbidden of ["/home/", "projects/wayfinder", "plugins/wayfinder/server"]) {
	if (serializedMcp.includes(forbidden)) throw new Error(`MCP configuration contains a source-checkout path: ${forbidden}`);
}
if (!(await stat(join(root, "server", "wayfinder-mcp.mjs"))).isFile()) throw new Error("bundled Wayfinder MCP entrypoint is missing");
const launcherPath = join(root, "server", "launch-wayfinder-mcp.sh");
if (!(await stat(launcherPath)).isFile()) throw new Error("bundled Wayfinder MCP launcher is missing");
const launcher = await readFile(launcherPath, "utf8");
if (!launcher.includes("readlink -f") || !launcher.includes("exec \"$NODE_EXECUTABLE\"")) throw new Error("launcher does not resolve and execute an absolute Node binary");
if (launcher.includes("/home/x24") || launcher.includes("projects/wayfinder")) throw new Error("launcher contains a source-checkout path");
for (const skill of ["wayfinder-audit", "wayfinder-implement", "wayfinder-adr", "wayfinder-amend"]) {
	if (!(await stat(join(root, "skills", skill, "SKILL.md"))).isFile()) throw new Error(`missing ${skill}/SKILL.md`);
}
console.log(`Codex plugin structure valid: ${root}`);
