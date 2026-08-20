import { readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const destination = join(homedir(), "plugins", "wayfinder");
const marketplacePath = join(homedir(), ".agents", "plugins", "marketplace.json");
try { await execFileAsync("codex", ["plugin", "remove", "wayfinder@personal"]); } catch { /* It may not be installed. */ }
await rm(destination, { recursive: true, force: true });
try {
	const marketplace = JSON.parse(await readFile(marketplacePath, "utf8"));
	marketplace.plugins = (marketplace.plugins ?? []).filter((plugin) => plugin.name !== "wayfinder");
	await writeFile(marketplacePath, JSON.stringify(marketplace, null, 2) + "\n");
} catch { /* The personal marketplace may not exist. */ }
console.log("Removed the local Wayfinder Codex plugin source and marketplace entry.");
