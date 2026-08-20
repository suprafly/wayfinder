import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const repositoryRoot = join(fileURLToPath(new URL("..", import.meta.url)));
const source = join(repositoryRoot, "plugins", "wayfinder");
const destination = join(homedir(), "plugins", "wayfinder");
const marketplacePath = join(homedir(), ".agents", "plugins", "marketplace.json");
await import("./build-codex-plugin.mjs");
await mkdir(join(homedir(), "plugins"), { recursive: true });
await cp(source, destination, { recursive: true, force: true });
const installedMcpPath = join(destination, ".mcp.json");
const installedMcp = JSON.parse(await readFile(installedMcpPath, "utf8"));
installedMcp.mcpServers.wayfinder.args = [join(destination, "server", "wayfinder-mcp.mjs")];
await writeFile(installedMcpPath, JSON.stringify(installedMcp, null, 2) + "\n");
await mkdir(join(homedir(), ".agents", "plugins"), { recursive: true });
let marketplace;
try { marketplace = JSON.parse(await readFile(marketplacePath, "utf8")); } catch { marketplace = { name: "personal", interface: { displayName: "Personal" }, plugins: [] }; }
marketplace.plugins = Array.isArray(marketplace.plugins) ? marketplace.plugins.filter((plugin) => plugin.name !== "wayfinder") : [];
marketplace.plugins.push({ name: "wayfinder", source: { source: "local", path: "./plugins/wayfinder" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" });
await writeFile(marketplacePath, JSON.stringify(marketplace, null, 2) + "\n");
try { await execFileAsync("codex", ["plugin", "remove", "wayfinder@personal"]); } catch { /* It may not be installed yet. */ }
await execFileAsync("codex", ["plugin", "add", "wayfinder@personal"]);
console.log(`Installed Wayfinder Codex plugin at ${destination}`);
