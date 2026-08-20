import { discoverLatestWorkItem, establishWork, resolveAmendWorkItem, resolveCurrentWorkItem, restoreWork } from "../control-plane.js";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { findingMarkdown } from "../core/audit-findings.js";
import { normalizeGeneratedMarkdown } from "../core/generated-text.js";

export function createBrfxWorkContext(runner, callbacks = {}) {
	return {
		name: "brfx",
		async establish(input) {
			const governance = await ensureBrfxProject(input.repositoryRoot);
			const onState = (state) => callbacks.onState?.({ ...state, brfxProject: governance });
			const state = await establishWork(input.intent, input.repositoryRoot, runner, input.activeWorkflow, onState, callbacks.onEvidence, input.workflowKind, input.timing);
			return { ...state, brfxProject: governance };
		},
		async restore(input) { return restoreWork(input.activeWorkflow, input.workflowKind, input.promptId); },
		async resolveAmend(input) { return resolveAmendWorkItem(input.activeWorkflow, input.lastCompletedWorkItem); },
		async resolveCurrent(input) { return resolveCurrentWorkItem(input.activeWorkflow, input.lastCompletedWorkItem, input.command ?? "work"); },
		async detectProject(repositoryRoot) { return ensureBrfxProject(repositoryRoot); },
		async listWorkItems(repositoryRoot) { return listBrfxWorkItems(runner, repositoryRoot); },
		async inspectWorkItem(workItem, repositoryRoot = workItem?.repositoryRoot ?? process.cwd()) { return inspectBrfxWorkItem(runner, workItem?.workItemId ?? workItem, repositoryRoot); },
		async materializeWorkContext(workItem, repositoryRoot = workItem?.repositoryRoot ?? process.cwd()) {
			return materializeBrfxWorkContext(runner, workItem, repositoryRoot);
		},
		async resolveWorkItem(input) { return resolveCanonicalWorkItem(runner, input); },
		async discoverLatest(repositoryRoot) {
			if (!(await ensureBrfxProject(repositoryRoot)).detected) return undefined;
			return discoverLatestWorkItem(repositoryRoot, runner);
		},
		async validateWorkItem(workItem) { return validateBrfxWorkItem(runner, workItem?.workItemId ?? workItem, workItem?.repositoryRoot ?? process.cwd(), callbacks); },
		async validate(workItem) { return validateBrfxState(runner, workItem?.repositoryRoot ?? process.cwd(), callbacks); },
		async listAdrs(repositoryRoot) { return listBrfxAdrs(runner, repositoryRoot); },
		async recordAdr(workItem, proposal) {
			const repositoryRoot = workItem?.repositoryRoot ?? process.cwd();
			if (!proposal?.title) throw new Error("BRFX ADR persistence requires a proposal title");
			const result = await runBrfxJson(runner, ["adr", "new", proposal.title], repositoryRoot, "BRFX adr new");
			callbacks.onEvidence?.({ type: "brfx-adr-command", workItemId: workItem?.workItemId, command: ["brfx", "adr", "new", proposal.title, "--root", repositoryRoot, "--format", "json"], result, proposal });
			const adrPath = extractCreatedAdrPath(result);
			if (!adrPath) throw new Error("BRFX adr new did not identify the created canonical ADR path");
			const absolutePath = resolve(repositoryRoot, adrPath);
			if (relative(resolve(repositoryRoot, "docs", "adrs"), absolutePath).startsWith("..")) throw new Error("BRFX adr new returned an ADR path outside docs/adrs");
			const scaffold = await readFile(absolutePath, "utf8");
			return { ...result, adrPath, scaffold };
		},
		async indexAdrs(workItem) {
			const repositoryRoot = workItem?.repositoryRoot ?? process.cwd();
			const result = await runBrfxJson(runner, ["adr", "index"], repositoryRoot, "BRFX adr index");
			callbacks.onEvidence?.({ type: "brfx-adr-index-command", workItemId: workItem?.workItemId, command: ["brfx", "adr", "index", "--root", repositoryRoot, "--format", "json"], result });
			return result;
		},
		async readAdr(workItem, adrPath) {
			const repositoryRoot = workItem?.repositoryRoot ?? process.cwd();
			if (typeof adrPath !== "string" || !/^docs\/adrs\/[^/]+\.md$/.test(adrPath)) throw new Error("canonical ADR path is invalid");
			const absolutePath = resolve(repositoryRoot, adrPath);
			if (relative(resolve(repositoryRoot, "docs", "adrs"), absolutePath).startsWith("..")) throw new Error("canonical ADR path is outside docs/adrs");
			return readFile(absolutePath, "utf8");
		},
		async recordRun(workItem, role = "audit") {
			if (!workItem?.workItemId) throw new Error("BRFX run persistence requires a Work Item ID");
			const repositoryRoot = workItem.repositoryRoot ?? process.cwd();
			const args = ["work", "run", workItem.workItemId, "--role", role, "--root", repositoryRoot, "--format", "json"];
			const result = await runner.run("brfx", args, repositoryRoot);
			if (result.code !== 0) throw new Error(`BRFX work run failed (exit ${result.code}): ${result.stderr || result.stdout}`);
			let parsed;
			try { parsed = JSON.parse(result.stdout); } catch { throw new Error("BRFX work run returned non-JSON output"); }
			callbacks.onEvidence?.({ type: "brfx-run-command", workItemId: workItem.workItemId, role, command: ["brfx", ...args], result: parsed });
			return parsed;
		},
		async recordFinding(workItem, finding) {
			if (!workItem?.workItemId) throw new Error("BRFX finding persistence requires a Work Item ID");
			if (typeof finding?.slug !== "string" || finding.slug.trim().length === 0) throw new Error("BRFX finding persistence requires a finding slug");
			if (typeof finding?.markdown !== "string" || finding.markdown.trim().length === 0) throw new Error("BRFX finding persistence requires Markdown content");
			const tempRoot = await mkdtemp(join(tmpdir(), ".wayfinder-finding-"));
			try {
				const file = join(tempRoot, "finding.md");
				await writeFile(file, normalizeGeneratedMarkdown(finding.markdown ?? findingMarkdown(finding)), "utf8");
				const args = ["work", "finding", workItem.workItemId, finding.slug, "--file", file, ...(finding.runId ? ["--run", finding.runId] : []), "--root", workItem.repositoryRoot ?? process.cwd(), "--format", "json"];
				const result = await runner.run("brfx", args, workItem.repositoryRoot ?? process.cwd());
				if (result.code !== 0) throw new Error(`BRFX work finding failed (exit ${result.code}): ${result.stderr || result.stdout}`);
				let parsed;
				try { parsed = JSON.parse(result.stdout); } catch { throw new Error("BRFX work finding returned non-JSON output"); }
				callbacks.onEvidence?.({ type: "brfx-finding-command", workItemId: workItem.workItemId, command: ["brfx", ...args], result: parsed });
				return parsed;
			} finally { await rm(tempRoot, { recursive: true, force: true }); }
		},
		async recordAmendment(workItem, amendment) {
			if (!workItem?.workItemId) throw new Error("BRFX amendment persistence requires a Work Item ID");
			if (typeof amendment?.slug !== "string" || amendment.slug.trim().length === 0) throw new Error("BRFX amendment persistence requires an amendment slug");
			if (typeof amendment?.markdown !== "string" || amendment.markdown.trim().length === 0) throw new Error("BRFX amendment persistence requires Markdown content");
			const tempRoot = await mkdtemp(join(tmpdir(), ".wayfinder-amendment-"));
			try {
				const file = join(tempRoot, "amendment.md");
				await writeFile(file, normalizeGeneratedMarkdown(amendment.markdown), "utf8");
				const repositoryRoot = workItem.repositoryRoot ?? process.cwd();
				const args = ["work", "amend", workItem.workItemId, amendment.slug, "--file", file, "--root", repositoryRoot, "--format", "json"];
				const result = await runner.run("brfx", args, repositoryRoot);
				if (result.code !== 0) throw new Error(`BRFX work amend failed (exit ${result.code}): ${result.stderr || result.stdout}`);
				const parsed = parseBrfxJson(result.stdout, "BRFX work amend");
				callbacks.onEvidence?.({ type: "brfx-amend-command", workItemId: workItem.workItemId, command: ["brfx", ...args], result: parsed });
				return parsed;
			} finally { await rm(tempRoot, { recursive: true, force: true }); }
		},
	};
}

async function runBrfxJson(runner, args, repositoryRoot, label) {
	const result = await runner.run("brfx", [...args, "--root", repositoryRoot, "--format", "json"], repositoryRoot);
	if (result.code !== 0) throw new Error(`${label} failed (exit ${result.code}): ${result.stderr || result.stdout}`);
	return parseBrfxJson(result.stdout.replace(/^@(?=\[|\{)/, ""), label);
}

async function listBrfxWorkItems(runner, repositoryRoot) {
	const value = await runBrfxJson(runner, ["work", "list"], repositoryRoot, "BRFX work list");
	if (!Array.isArray(value)) throw new Error("BRFX work list returned a non-array inventory");
	return value.map((item) => normalizeWorkItemMetadata(item, repositoryRoot)).filter(Boolean);
}

async function inspectBrfxWorkItem(runner, workItemId, repositoryRoot) {
	if (!workItemId) throw new Error("BRFX Work Item inspection requires a canonical Work Item ID");
	return normalizeWorkItemMetadata(await runBrfxJson(runner, ["work", "inspect", workItemId], repositoryRoot, "BRFX work inspect"), repositoryRoot);
}

async function materializeBrfxWorkContext(runner, workItem, repositoryRoot) {
	const item = typeof workItem === "object" ? workItem : await inspectBrfxWorkItem(runner, workItem, repositoryRoot);
	if (!item?.workItemDir) return item;
	const root = resolve(repositoryRoot);
	const directory = resolve(item.workItemDir);
	if (relative(root, directory).startsWith("..")) throw new Error("BRFX Work Item directory is outside the repository root");
	const readOptional = async (path) => {
		try { return await readFile(path, "utf8"); } catch { return undefined; }
	};
	const readCollection = async (name) => {
		const collection = join(directory, name);
		let entries;
		try { entries = await readdir(collection, { withFileTypes: true }); } catch { return []; }
		const files = entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name));
		const records = [];
		for (const entry of files) {
			const path = join(collection, entry.name);
			const content = await readOptional(path);
			if (content !== undefined) records.push({ id: entry.name.replace(/\.md$/, ""), path: relative(root, path).split(sep).join("/"), content });
		}
		return records;
	};
	const seed = await readOptional(join(directory, "seed.md"));
	const decisions = await readOptional(join(directory, "decisions.md"));
	const amendments = await readCollection("amendments");
	const findings = await readCollection("findings");
	const runs = await readCollection("runs");
	return { ...item, materialized: true, seed: seed === undefined ? undefined : { path: relative(root, join(directory, "seed.md")).split(sep).join("/"), content: seed }, decisions: decisions === undefined ? undefined : { path: relative(root, join(directory, "decisions.md")).split(sep).join("/"), content: decisions }, amendments, findings, runs };
}

async function listBrfxAdrs(runner, repositoryRoot) {
	const indexPath = join(repositoryRoot, "docs", "adrs", "ADR_INDEX.md");
	try {
		const index = await readFile(indexPath, "utf8");
		const documents = [];
		for (const match of index.matchAll(/\|\s*(ADR-[0-9]+)\s*\|\s*([^|]+?)\s*\|\s*\[document\]\(([^)]+)\)/g)) {
			const path = decodeURIComponent(match[3]);
			const absolute = resolve(repositoryRoot, "docs", "adrs", path);
			if (relative(resolve(repositoryRoot, "docs", "adrs"), absolute).startsWith("..")) continue;
			documents.push({ id: match[1], title: match[2].trim(), path: join("docs", "adrs", path), content: await readFile(absolute, "utf8") });
		}
		return documents;
	} catch { return []; }
}

function extractCreatedAdrPath(value) {
	const candidates = [
		value?.adrPath,
		value?.path,
		value?.adr?.path,
		...(Array.isArray(value?.applied_changes) ? value.applied_changes.filter((change) => change?.operation === "create_file").map((change) => change.path) : []),
	];
	return candidates.find((path) => typeof path === "string" && /^docs\/adrs\/[^/]+\.md$/.test(path));
}

async function validateBrfxWorkItem(runner, workItemId, repositoryRoot, callbacks) {
	if (!workItemId) throw new Error("BRFX Work Item validation requires a canonical Work Item ID");
	const result = await runBrfxJson(runner, ["work", "validate", workItemId], repositoryRoot, "BRFX work validate");
	callbacks.onEvidence?.({ type: "brfx-work-validation", workItemId, repositoryRoot, result });
	return { ...result, valid: result.final_status === "success" };
}

function normalizeWorkItemMetadata(item, repositoryRoot) {
	if (!item || typeof item.id !== "string") return undefined;
	const workItemDir = typeof item.path === "string" ? join(repositoryRoot, item.path) : undefined;
	return { ...item, workItemId: item.id, workItemDir, seedPath: workItemDir ? join(workItemDir, "seed.md") : undefined, repositoryRoot };
}

async function resolveCanonicalWorkItem(runner, input) {
	const inventory = await listBrfxWorkItems(runner, input.repositoryRoot);
	const match = inventory.find((item) => item.workItemId === input.workItemId);
	return match ? { source: "brfx-inventory", workItem: match } : undefined;
}

async function ensureBrfxProject(repositoryRoot) {
	const projectPath = join(repositoryRoot, "project.yml");
	try { await access(projectPath); }
	catch { return { detected: false, source: undefined }; }
	const source = await readFile(projectPath, "utf8");
	if (!/^\s*version\s*:\s*\d+/m.test(source) || !/^\s*applications\s*:/m.test(source)) throw new Error("BRFX project.yml is not a valid project declaration");
	return { detected: true, source: projectPath };
}

async function validateBrfxState(runner, repositoryRoot, callbacks) {
	const args = ["validate", "--root", repositoryRoot, "--format", "json"];
	const result = await runner.run("brfx", args, repositoryRoot);
	let parsed;
	try { parsed = parseBrfxJson(result.stdout, "BRFX validate"); }
	catch (error) { throw new Error(`BRFX repository validation failed (exit ${result.code}): ${result.stderr || error.message}`); }
	callbacks.onEvidence?.({ type: "brfx-validation", repositoryRoot, command: ["brfx", ...args], result: parsed });
	return { ...parsed, valid: result.code === 0 && parsed.final_status === "success" };
}

function parseBrfxJson(value, label) {
	try { return JSON.parse(value); } catch { throw new Error(`${label} returned non-JSON output`); }
}
