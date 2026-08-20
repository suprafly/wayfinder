import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = join(fileURLToPath(new URL("..", import.meta.url)));
const pluginRoot = join(repositoryRoot, "plugins", "wayfinder");
const bundledCore = join(pluginRoot, "server", "wayfinder-core");
await mkdir(bundledCore, { recursive: true });
await cp(join(repositoryRoot, "src"), bundledCore, { recursive: true });
await writeFile(join(bundledCore, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n");
console.log(`Built Codex plugin core at ${bundledCore}`);
