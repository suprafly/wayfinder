import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

export const REPOSITORY_CONTEXT_LIMITS = Object.freeze({ topLevel: 80, childrenPerDirectory: 24, relevantTrees: 18, depth: 2 });

const NOISE_NAMES = new Set([".git", ".hg", ".svn", "node_modules", "vendor", "dist", "build", "out", "coverage", ".cache", ".next", ".turbo", "tmp", "target"]);
const CONVENTIONAL_PATHS = ["src", "tests", "test", "docs", "config", "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "project.yml", "architecture.yml", "Justfile", "Makefile"];

function relativeRepositoryPath(root, value) {
	if (typeof value !== "string" || !value.trim() || /^([a-z]+:|\/)/i.test(value)) return undefined;
	const normalized = value.trim().replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/\*\*?$/, "");
	if (!normalized || normalized.split("/").includes("..")) return undefined;
	const absolute = resolve(root, normalized);
	const result = relative(root, absolute).split(sep).join("/");
	return result && result !== "." && !result.startsWith("../") ? result : undefined;
}

function collectPathStrings(value, paths = []) {
	if (typeof value === "string") {
		if (value.includes("/") && !value.includes("://")) paths.push(value);
		return paths;
	}
	if (Array.isArray(value)) for (const item of value) collectPathStrings(item, paths);
	else if (value && typeof value === "object") for (const item of Object.values(value)) collectPathStrings(item, paths);
	return paths;
}

async function listDirectory(root, path, depth, limits) {
	if (depth > limits.depth) return [];
	let entries;
	try { entries = await readdir(join(root, path), { withFileTypes: true }); } catch { return []; }
	return entries
		.filter((entry) => !NOISE_NAMES.has(entry.name))
		.sort((left, right) => left.name.localeCompare(right.name))
		.slice(0, limits.childrenPerDirectory)
		.map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file", ...(entry.isDirectory() && depth < limits.depth ? { children: [] } : {}) }));
}

async function exists(root, path) {
	try { return (await stat(join(root, path))).isDirectory() ? "directory" : "file"; } catch { return undefined; }
}

function materializeWorkContext(value) {
	if (!value || typeof value !== "object") return undefined;
	const fields = ["workItemId", "workItemDir", "seedPath", "repositoryRoot", "intent", "intentFingerprint", "workflowKind"];
	const context = Object.fromEntries(fields.filter((field) => typeof value[field] === "string").map((field) => [field, value[field]]));
	return Object.keys(context).length ? context : undefined;
}

export function renderRepositoryContext(context) {
	const lines = ["Repository structure", "", `root: ${context.root}`];
	if (context.workContext) {
		lines.push("", "Work Context");
		for (const [label, value] of [["Work Item", context.workContext.workItemId], ["canonical seed", context.workContext.seedPath], ["Work Item directory", context.workContext.workItemDir]]) {
			if (value) lines.push(`- ${label}: ${value}`);
		}
	}
	lines.push("", "top-level:");
	for (const entry of context.topLevel ?? []) lines.push(`- ${entry.name}${entry.type === "directory" ? "/" : ""}`);
	if (context.relevantTrees?.length) {
		lines.push("", "relevant topology:");
		for (const tree of context.relevantTrees) {
			lines.push(`${tree.path}/`);
			for (const entry of tree.entries ?? []) lines.push(`  - ${entry.name}${entry.type === "directory" ? "/" : ""}`);
		}
	}
	if (context.notableFiles?.length) lines.push("", `notable files: ${context.notableFiles.join(", ")}`);
	lines.push("", "Repository navigation:", "- Use the supplied repository map for initial navigation.", "- Begin from supplied Sextant realization paths and nearby topology.", "- Use repository-local read/search capabilities for source discovery.", "- Do not use external web search for local repository structure.");
	return lines.join("\n");
}

export function createRepositoryContext(options = {}) {
	const limits = { ...REPOSITORY_CONTEXT_LIMITS, ...(options.limits ?? {}) };
	return {
		name: "repository",
		async gather(input = {}) {
			const root = resolve(input.repositoryRoot ?? input.root ?? process.cwd());
			const topLevel = await listDirectory(root, ".", 0, { ...limits, depth: 0 });
			const candidates = new Set(CONVENTIONAL_PATHS);
			for (const value of collectPathStrings(input.orientation ?? input.sextantContext)) {
				const path = relativeRepositoryPath(root, value);
				if (path) candidates.add(path);
			}
			for (const candidate of [...candidates]) {
				let parent = candidate.includes("/") ? candidate.slice(0, candidate.lastIndexOf("/")) : undefined;
				if (await exists(root, candidate) === "file") {
					while (parent) {
						candidates.add(parent);
						parent = parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : undefined;
					}
				}
			}
			const relevantTrees = [];
			for (const candidate of [...candidates].sort()) {
				if (relevantTrees.length >= limits.relevantTrees) break;
				const type = await exists(root, candidate);
				if (type !== "directory") continue;
				relevantTrees.push({ path: candidate, entries: await listDirectory(root, candidate, 1, limits) });
			}
			const notableFiles = topLevel.filter((entry) => entry.type === "file").map((entry) => entry.name).filter((name) => /^(package|project|architecture|Justfile|Makefile|README)/i.test(name)).slice(0, limits.childrenPerDirectory);
			const workContext = materializeWorkContext(input.workContext ?? input.workItem);
			const result = { root, topLevel, relevantTrees, notableFiles, ...(workContext ? { workContext } : {}) };
			return { ...result, presentation: renderRepositoryContext(result) };
		},
	};
}
