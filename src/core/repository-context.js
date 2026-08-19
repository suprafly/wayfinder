import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

export const REPOSITORY_CONTEXT_LIMITS = Object.freeze({ topLevel: 16, childrenPerDirectory: 12, relevantTrees: 12, maxLines: 90, maxChars: 16000, maxDepth: 1 });
const NOISE_NAMES = new Set([".git", ".hg", ".svn", ".svelte-kit", ".vscode", ".opencode", "node_modules", "vendor", "dist", "build", "out", "coverage", ".cache", ".next", ".turbo", "tmp", "target", "generated"]);
const LANDMARKS = ["src", "tests", "test", "docs", "config", "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "project.yml", "architecture.yml", "Justfile", "Makefile", "README.md", "AGENTS.md"];
const READ_CAPABILITIES = new Set(["read", "grep", "find", "rg", "ls", "search"]);

function relativeRepositoryPath(root, value) {
	if (typeof value !== "string" || !value.trim() || /^([a-z]+:|\/)/i.test(value)) return undefined;
	const normalized = value.trim().replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/\*\*?$/, "");
	if (!normalized || normalized.split("/").includes("..")) return undefined;
	const result = relative(root, resolve(root, normalized)).split(sep).join("/");
	return result && result !== "." && !result.startsWith("../") ? result : undefined;
}

function collectPathStrings(value, paths = []) {
	if (typeof value === "string") { if (value.includes("/") && !value.includes("://")) paths.push(value); return paths; }
	if (Array.isArray(value)) for (const item of value) collectPathStrings(item, paths);
	else if (value && typeof value === "object") for (const item of Object.values(value)) collectPathStrings(item, paths);
	return paths;
}

function activeWorkTree(root, value) {
	const dir = value?.workItemDir;
	if (typeof dir !== "string") return undefined;
	const result = relative(root, resolve(dir)).split(sep).join("/");
	return result && !result.startsWith("..") ? result : undefined;
}

function suppressed(path, activeDir) {
	return path.split("/").some((part) => NOISE_NAMES.has(part)) || (activeDir && (path === "docs/work" || path === activeDir || path.startsWith(`${activeDir}/`)));
}

async function entriesAt(root, path, limit) {
	try {
		const entries = (await readdir(join(root, path), { withFileTypes: true })).filter((entry) => !NOISE_NAMES.has(entry.name)).sort((left, right) => left.name.localeCompare(right.name));
		return { entries: entries.slice(0, limit).map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" })), omitted: Math.max(0, entries.length - limit) };
	} catch { return { entries: [], omitted: 0 }; }
}

async function exists(root, path) { try { return (await stat(join(root, path))).isDirectory() ? "directory" : "file"; } catch { return undefined; } }
function boundedText(value, budget) { const text = typeof value === "string" ? value : ""; return text.length <= budget ? { text, truncated: false } : { text: `${text.slice(0, Math.max(0, budget - 80))}\n[Work Context content truncated by Wayfinder]`, truncated: true }; }

function materializeWorkContext(value) {
	if (!value || typeof value !== "object") return undefined;
	const context = { workItemId: value.workItemId, workItemDir: value.workItemDir, seedPath: value.seedPath, repositoryRoot: value.repositoryRoot, materialized: Boolean(value.materialized) };
	for (const key of ["seed", "decisions"]) if (value[key]?.content !== undefined) context[key] = { path: value[key].path, ...boundedText(value[key].content, 4000) };
	for (const key of ["amendments", "findings", "runs"]) if (Array.isArray(value[key])) context[key] = value[key].map((record) => ({ id: record.id, path: record.path, ...boundedText(record.content, key === "runs" ? 1200 : 2500) }));
	return context.workItemId || context.seed || context.decisions || context.amendments?.length || context.findings?.length || context.runs?.length ? context : undefined;
}

function renderWorkContext(work) {
	const lines = ["Work Context", `Work Item: ${work.workItemId ?? "unresolved"}`];
	if (work.seed) lines.push("", `Original intent (${work.seed.path}):`, work.seed.text);
	if (work.decisions) lines.push("", `Decisions (${work.decisions.path}):`, work.decisions.text); else lines.push("", "Decisions: none supplied");
	for (const [label, key] of [["Amendments", "amendments"], ["Prior findings", "findings"], ["Run provenance", "runs"]]) { lines.push("", `${label}:`); const records = work[key] ?? []; if (!records.length) lines.push("- none supplied"); for (const [index, record] of records.entries()) lines.push(`${index + 1}. ${record.id ?? record.path ?? "record"} (${record.path ?? "canonical BRFX record"})`, record.text); }
	return lines;
}

export function renderRepositoryContext(context) {
	const lines = ["Repository structure", "", `root: ${context.root}`];
	if (context.workContext) lines.push("", ...renderWorkContext(context.workContext));
	if (context.exactFiles?.length) { lines.push("", "Exact realization evidence [file]:"); for (const file of context.exactFiles) lines.push(`- ${file} [file]`); }
	lines.push("", "top-level:");
	for (const entry of context.topLevel ?? []) lines.push(`- ${entry.name} [${entry.type}]`);
	if (context.relevantTrees?.length) { lines.push("", "relevant landmarks:"); for (const tree of context.relevantTrees) { lines.push(`${tree.path}/ [directory, ${tree.manifest ?? "complete"}]`); for (const entry of tree.entries ?? []) lines.push(`  - ${entry.name} [${entry.type}]`); if (tree.omitted) lines.push(`  - ... ${tree.omitted} more files omitted`); } }
	if (context.notableFiles?.length) lines.push("", `notable files: ${context.notableFiles.join(", ")}`);
	lines.push("", "Repository navigation", "- Use this map as the starting point.", "- Paths marked [file] may be read directly.", "- Paths marked [directory] are navigation landmarks, not readable files; do not call read on a directory.", "- Choose a concrete child file from the supplied manifest; do not invent conventional filenames such as index.ts or README.md.", "- A complete manifest covers every immediate relevant child; a partial manifest is incomplete and cannot support universal claims about that directory.", "- The active Work Item is already materialized above; do not rediscover it under docs/work/.", "- Only claim what successfully inspected repository evidence establishes. Failed reads, missing paths, unavailable tools, and uninspected directories are not positive evidence.", "- Do not infer universal claims from a partial inventory.", "- Do not use external web search for local repository structure.");
	if (context.capabilities) { lines.push("", "Investigation capabilities:"); for (const name of context.capabilities.available ?? []) lines.push(`- available: ${name}`); if (context.capabilities.classes?.length) lines.push(`- available classes: ${context.capabilities.classes.join(", ")}`); for (const name of context.capabilities.unavailable ?? []) lines.push(`- unavailable: ${name}`); }
	const maxLines = context.maxLines ?? REPOSITORY_CONTEXT_LIMITS.maxLines;
	if (lines.length > maxLines) lines.splice(maxLines - 1, lines.length, `[Repository map truncated by Wayfinder at ${maxLines} lines]`);
	const rendered = lines.join("\n");
	const maxChars = context.maxChars ?? REPOSITORY_CONTEXT_LIMITS.maxChars;
	return rendered.length <= maxChars ? rendered : `${rendered.slice(0, Math.max(0, maxChars - 60))}\n[Repository map truncated by Wayfinder at ${maxChars} characters]`;
}

function normalizeKnownPath(context, value, cwd = context?.root) {
	if (typeof value !== "string" || !value.trim() || !context?.root) return undefined;
	const absolute = resolve(cwd ?? context.root, value);
	const path = relative(context.root, absolute).split(sep).join("/");
	return !path || path === "." || path.startsWith("../") ? undefined : path;
}

function childrenFor(context, path) {
	const tree = (context.relevantTrees ?? []).find((candidate) => candidate.path === path);
	return (tree?.entries ?? []).map((entry) => `${entry.name}${entry.type === "directory" ? "/" : ""}`);
}

function knownEntries(context) {
	const directories = new Set((context.topLevel ?? []).filter((entry) => entry.type === "directory").map((entry) => entry.name));
	const files = new Set((context.topLevel ?? []).filter((entry) => entry.type === "file").map((entry) => entry.name));
	for (const file of context.exactFiles ?? []) files.add(file);
	for (const tree of context.relevantTrees ?? []) { directories.add(tree.path); for (const entry of tree.entries ?? []) (entry.type === "directory" ? directories : files).add(`${tree.path}/${entry.name}`); }
	return { directories, files };
}

export function classifyRepositoryPath(context, value, cwd = context?.root) {
	const path = normalizeKnownPath(context, value, cwd);
	if (!path) return { status: "unknown", path: value };
	const known = knownEntries(context);
	if (known.directories.has(path)) return { status: "directory", path, children: childrenFor(context, path) };
	if (known.files.has(path)) return { status: "file", path };
	for (const tree of context.relevantTrees ?? []) {
		if (tree.manifest === "complete" && path.startsWith(`${tree.path}/`) && path.split("/").length === tree.path.split("/").length + 1) return { status: "absent-complete", path, parent: tree.path, children: childrenFor(context, tree.path) };
	}
	return { status: "unknown", path };
}

export async function guardRepositoryRead(context, value, cwd = context?.root) {
	const knowledge = classifyRepositoryPath(context, value, cwd);
	if (knowledge.status === "directory") return { ...knowledge, allowed: false, reason: `Path is a directory, not a readable file: ${knowledge.path}.` };
	if (knowledge.status === "absent-complete") return { ...knowledge, allowed: false, reason: `Path is not present in the complete supplied manifest for ${knowledge.parent}.` };
	if (knowledge.status === "unknown" && knowledge.path && context?.root) {
		try {
			if ((await stat(join(context.root, knowledge.path))).isDirectory()) return { ...knowledge, status: "directory", allowed: false, children: childrenFor(context, knowledge.path), reason: `Path is a directory, not a readable file: ${knowledge.path}.` };
		} catch { /* Unknown paths remain safe to pass through for normal repository lookup. */ }
	}
	return { ...knowledge, allowed: true };
}

function orientationPathData(root, orientation, activeDir) {
	const paths = [];
	for (const value of collectPathStrings(orientation)) { const path = relativeRepositoryPath(root, value); if (path && !suppressed(path, activeDir) && !paths.includes(path)) paths.push(path); }
	return { paths, exactFiles: paths.filter((path) => path.includes(".") && !path.endsWith("/")) };
}

function semanticWords(value) { return new Set(String(value ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2)); }

export function createRepositoryContext(options = {}) {
	const limits = { ...REPOSITORY_CONTEXT_LIMITS, ...(options.limits ?? {}) };
	return { name: "repository", async gather(input = {}) {
		const root = resolve(input.repositoryRoot ?? input.root ?? process.cwd());
		const workContext = materializeWorkContext(input.workContext ?? input.workItem);
		const activeDir = activeWorkTree(root, workContext ?? input.workItem);
		const topEntries = (await entriesAt(root, ".", Math.max(limits.topLevel * 3, 48))).entries;
		const topNames = new Set(LANDMARKS);
		const orientation = input.orientation ?? input.sextantContext;
		for (const value of collectPathStrings(orientation)) { const path = relativeRepositoryPath(root, value); if (path) topNames.add(path.split("/")[0]); }
		const topLevel = topEntries.filter((entry) => topNames.has(entry.name) && !suppressed(entry.name, activeDir)).slice(0, limits.topLevel);
		const orientationData = orientationPathData(root, orientation, activeDir);
		const exact = orientationData.paths;
		const parents = [];
		for (const path of exact) { const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined; if (parent && !parents.includes(parent) && !suppressed(parent, activeDir)) parents.push(parent); }
		const ancestor = parents.map((path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined).filter(Boolean);
		const intentWords = semanticWords(input.intent);
		const orientationWords = semanticWords(JSON.stringify(orientation));
		const candidateSeeds = [...new Set([...exact, ...parents, ...ancestor, ...LANDMARKS.filter((path) => !suppressed(path, activeDir))])];
		const score = (path) => { const lower = path.toLowerCase(); const exactRank = exact.includes(path) ? 0 : parents.includes(path) ? 1 : 3; const lexical = [...intentWords].filter((word) => lower.includes(word)).length; const declared = [...orientationWords].filter((word) => lower.split("/").at(-1) === word || lower.includes(`/${word}/`)).length; const testRank = /(^|\/)tests?\//i.test(path) ? 0 : 1; return [exactRank, -(declared + lexical), testRank, path]; };
		const compare = (left, right) => { const a = score(left); const b = score(right); for (let index = 0; index < a.length; index += 1) { if (a[index] < b[index]) return -1; if (a[index] > b[index]) return 1; } return 0; };
		const ordered = candidateSeeds.sort(compare);
		const relevantTrees = [];
		for (const candidate of ordered) { if (relevantTrees.length >= limits.relevantTrees) break; if (relevantTrees.some((tree) => tree.path === candidate) || await exists(root, candidate) !== "directory") continue; const listed = await entriesAt(root, candidate, limits.childrenPerDirectory); const entries = listed.entries.filter((entry) => !suppressed(`${candidate}/${entry.name}`, activeDir)); relevantTrees.push({ path: candidate, entries, omitted: listed.omitted, manifest: listed.omitted ? "partial" : "complete" }); }
		const notableFiles = topLevel.filter((entry) => entry.type === "file").map((entry) => entry.name);
		const active = Array.isArray(input.activeCapabilities) ? input.activeCapabilities.map(String) : [];
		const available = active.filter((name) => READ_CAPABILITIES.has(name));
		const unavailable = ["shell execution", "arbitrary directory listing", "external web search", "direct Sextant tool calls"].filter((name) => !available.includes(name));
		const result = { root, topLevel, exactFiles: orientationData.exactFiles, relevantTrees, notableFiles, maxLines: limits.maxLines, maxChars: limits.maxChars, maxDepth: limits.maxDepth, capabilities: { available, classes: input.activeCapabilityClasses ?? [], unavailable }, ...(workContext ? { workContext } : {}) };
		return { ...result, presentation: renderRepositoryContext(result) };
	} };
}
