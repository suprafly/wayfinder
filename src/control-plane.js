import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createGovernedTask } from "./core/governed-task.js";
import { renderRepositoryContext } from "./core/repository-context.js";
import { ensureFinalNewline } from "./core/generated-text.js";

export class ControlPlaneError extends Error {}

export const MUTATION_POLICIES = {
	WORK: "work-closed",
	ASSEMBLE: "assemble-closed",
	IMPLEMENT: "implement-open-after-transition",
	AUDIT: "audit-read-only",
	ADR: "adr-read-only",
	ADR_AUTHORING: "adr-scoped-authoring",
	AMEND: "amend-closed",
};

export const DIRECT_CONCEPT_CAP = 3;
export const DIRECT_ARCHITECTURE_CAP = 2;
export const DIRECT_RULE_CAP = 5;
export const MATCHED_RULE_FAMILY_CAP = 3;
export const RULE_FAMILY_RULE_CAP = 6;
export const VERIFICATION_CONFIG_FILES = ["wayfinder.json", ".wayfinder.json"];
export const RELATED_CONCEPT_CAP = 2;
export const ORIENTATION_PROJECTION_MAX_BYTES = 12000;
export const TIMED_WORKFLOW_KINDS = new Set(["implement", "audit", "amend", "adr"]);
export const GOVERNED_COMPLETION_REPORT_INSTRUCTIONS = [
	"Completion report requirement:",
	"When this governed workflow produces a completion report and repository changes were made, end the report with the final section title `Suggested git commit message` followed by one suggested message describing the actual completed change.",
	"Generate that message using the commit-message conventions already supplied by the active repository and host instructions. Wayfinder does not prescribe a commit-message style.",
	"Do not create a commit or stage files; only suggest the message.",
].join("\n");

export function createWorkflowTiming(workflowKind, startedAtMs = Date.now()) {
	const startedAt = new Date(startedAtMs).toISOString();
	return {
		workflowKind,
		status: "active",
		started_at: startedAt,
		phases: { total: { started_at: startedAt } },
	};
}

export function updateWorkflowPhase(timing, phase, action, nowMs = Date.now()) {
	if (!timing) return timing;
	const phases = { ...(timing.phases ?? {}) };
	const current = { ...(phases[phase] ?? {}) };
	if (action === "start" && !current.started_at) {
		current.started_at = new Date(nowMs).toISOString();
	}
	if (action === "end" && current.started_at && !current.completed_at) {
		current.completed_at = new Date(nowMs).toISOString();
		current.elapsed_ms = Math.max(0, nowMs - Date.parse(current.started_at));
	}
	phases[phase] = current;
	return { ...timing, phases };
}

export function finishWorkflowTiming(timing, status = "completed", nowMs = Date.now()) {
	if (!timing) return timing;
	const finished = updateWorkflowPhase(timing, "total", "end", nowMs);
	const completedAt = new Date(nowMs).toISOString();
	const total = finished.phases.total;
	const result = { ...finished, status, elapsed_ms: total.elapsed_ms };
	if (status === "failed") result.failed_at = completedAt;
	else result.completed_at = completedAt;
	return result;
}

export function formatElapsed(ms) {
	const seconds = Math.max(0, Math.floor(Number(ms ?? 0) / 1000));
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function elapsedForTiming(timing, nowMs = Date.now()) {
	if (!timing) return 0;
	if (typeof timing.elapsed_ms === "number") return timing.elapsed_ms;
	const started = Date.parse(timing.started_at);
	return Number.isFinite(started) ? Math.max(0, nowMs - started) : 0;
}

export function workItemAssociation(state) {
	if (!state?.workItemId || !state.seedPath) return undefined;
	return {
		workItemId: state.workItemId,
		workItemDir: state.workItemDir,
		seedPath: state.seedPath,
		intent: state.intent,
		intentFingerprint: state.intentFingerprint,
		workflowKind: state.workflowKind,
		repositoryRoot: state.repositoryRoot,
	};
}

function compareWorkItemIds(left, right) {
	const leftId = String(left.workItemId);
	const rightId = String(right.workItemId);
	return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

function stateBelongsToRepository(state, repositoryRoot) {
	if (!repositoryRoot || !state?.repositoryRoot) return true;
	return resolve(state.repositoryRoot) === resolve(repositoryRoot);
}

export function restoreControlPlaneState(entries, repositoryRoot) {
	let activeWorkflow;
	let lastCompletedWorkItem;
	for (const entry of entries ?? []) {
		if (entry?.type !== "custom" || entry.customType !== "brfx-sextant-control-plane-state") continue;
		const data = entry.data;
		if (!data || typeof data !== "object") continue;
		const hasEnvelope = Object.hasOwn(data, "activeWorkflow") || Object.hasOwn(data, "lastCompletedWorkItem");
		if (hasEnvelope) {
			if (stateBelongsToRepository(data.activeWorkflow, repositoryRoot)) activeWorkflow = data.activeWorkflow;
			if (stateBelongsToRepository(data.lastCompletedWorkItem, repositoryRoot) && workItemAssociation(data.lastCompletedWorkItem) && (!lastCompletedWorkItem || compareWorkItemIds(data.lastCompletedWorkItem, lastCompletedWorkItem) >= 0)) {
				lastCompletedWorkItem = data.lastCompletedWorkItem;
			}
			if (stateBelongsToRepository(data, repositoryRoot) && data.status === "completed" && workItemAssociation(data) && (!lastCompletedWorkItem || compareWorkItemIds(data, lastCompletedWorkItem) >= 0)) {
				lastCompletedWorkItem = data;
			}
			continue;
		}
		if (!stateBelongsToRepository(data, repositoryRoot)) continue;
		if (data.status === "completed" || data.status === "complete") {
			activeWorkflow = undefined;
			if (workItemAssociation(data) && (!lastCompletedWorkItem || compareWorkItemIds(data, lastCompletedWorkItem) >= 0)) lastCompletedWorkItem = data;
		} else {
			activeWorkflow = data;
		}
	}
	return { activeWorkflow, lastCompletedWorkItem };
}

export function resolveAmendWorkItem(activeWorkflow, lastCompletedWorkItem) {
	return resolveCurrentWorkItem(activeWorkflow, lastCompletedWorkItem, "/amend");
}

export function resolveCurrentWorkItem(activeWorkflow, lastCompletedWorkItem, command = "work") {
	if (activeWorkflow?.status === "unresolved" && workItemAssociation(activeWorkflow)) {
		return { source: "active-workflow", workItem: workItemAssociation(activeWorkflow) };
	}
	if (workItemAssociation(lastCompletedWorkItem)) {
		return { source: "completed-workflow", workItem: workItemAssociation(lastCompletedWorkItem) };
	}
	throw new ControlPlaneError(`/${command} could not resolve an associated BRFX Work Item; no active or completed Work Item is available.`);
}

export async function discoverLatestWorkItem(cwd, runner) {
	if (runner?.run) {
		const result = await runner.run("brfx", ["work", "list", "--root", cwd, "--format", "json"], cwd);
		if (result.code !== 0) throw new ControlPlaneError(`BRFX Work Item inventory failed (exit ${result.code}): ${result.stderr || result.stdout}`);
		let value;
		try { value = JSON.parse(result.stdout.replace(/^@(?=\[)/, "")); } catch { throw new ControlPlaneError("BRFX Work Item inventory returned non-JSON output"); }
		if (!Array.isArray(value)) return discoverLatestWorkItem(cwd);
		const candidates = value.filter((item) => item && typeof item.id === "string" && /^WRK-[A-Za-z0-9]{26}$/.test(item.id)).map((item) => {
			const workItemDir = typeof item.path === "string" ? resolve(cwd, item.path) : undefined;
			return { workItemId: item.id, workItemDir, seedPath: workItemDir ? resolve(workItemDir, "seed.md") : undefined, repositoryRoot: cwd, metadata: item };
		});
		const selected = candidates.sort((left, right) => right.workItemId.localeCompare(left.workItemId)).at(0);
		return selected ? { source: "repository-latest-brfx-inventory", workItem: selected } : undefined;
	}
	// Compatibility fallback for callers with no BRFX runner. Normal adapter resolution supplies one.
	let entries;
	try { entries = await readdir(resolve(cwd, "docs/work"), { withFileTypes: true }); } catch { return undefined; }
	const candidates = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => {
			const match = entry.name.match(/^(WRK-[A-Za-z0-9]+)--/);
			return match ? { workItemId: match[1], workItemDir: resolve(cwd, "docs/work", entry.name), seedPath: resolve(cwd, "docs/work", entry.name, "seed.md") } : undefined;
		})
		.filter(Boolean);
	const ids = new Set(candidates.map((candidate) => candidate.workItemId));
	if (ids.size !== candidates.length) throw new ControlPlaneError("/amend found ambiguous duplicate BRFX Work Item IDs in docs/work.");
	for (const candidate of candidates.sort((left, right) => right.workItemId < left.workItemId ? -1 : right.workItemId > left.workItemId ? 1 : 0)) {
		try { await access(candidate.seedPath); return { source: "repository-latest-work-item", workItem: candidate }; } catch { /* ignore incomplete directories */ }
	}
	return undefined;
}

export async function discoverSextantConfig(cwd) {
	for (const relativePath of ["architecture.yml", ".sextant.yml", "config/architecture.yml"]) {
		try { await access(resolve(cwd, relativePath)); return resolve(cwd, relativePath); } catch { /* try next supported convention */ }
	}
	return undefined;
}

export async function discoverVerificationConfig(cwd) {
	for (const relativePath of VERIFICATION_CONFIG_FILES) {
		const path = resolve(cwd, relativePath);
		try {
			const source = await readFile(path, "utf8");
			let parsed;
			try { parsed = JSON.parse(source); } catch { throw new ControlPlaneError(`Wayfinder verification configuration ${relativePath} is not valid JSON`); }
			const schemaVersion = parsed?.version ?? parsed?.verification?.version ?? 1;
			if (!Number.isInteger(schemaVersion) || schemaVersion < 1) throw new ControlPlaneError(`Wayfinder verification configuration ${relativePath} has an invalid schema version`);
			const phases = parsed?.verification?.phases;
			if (!Array.isArray(phases)) throw new ControlPlaneError(`Wayfinder verification configuration ${relativePath} must define verification.phases[]`);
			const ids = new Set();
			const knownWorkflows = new Set(["implement", "audit"]);
			const normalized = phases.map((phase, index) => {
				if (!phase || typeof phase.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(phase.id)) throw new ControlPlaneError(`Wayfinder verification phase ${index + 1} has an invalid id`);
				const unsupported = Object.keys(phase ?? {}).filter((key) => !["id", "command", "args", "required", "workflows", "cwd", "description"].includes(key));
				if (unsupported.length) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id ?? index + 1} has unsupported fields: ${unsupported.join(", ")}`);
				if (ids.has(phase.id)) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} is duplicated`);
				ids.add(phase.id);
				if (phase.command !== undefined && (typeof phase.command !== "string" || !phase.command)) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} has an invalid command`);
				if (phase.args !== undefined && (!Array.isArray(phase.args) || phase.args.some((arg) => typeof arg !== "string"))) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} has invalid args`);
				if (phase.required !== undefined && typeof phase.required !== "boolean") throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} has an invalid required flag`);
				if (phase.workflows !== undefined && (!Array.isArray(phase.workflows) || phase.workflows.length === 0 || phase.workflows.some((workflow) => typeof workflow !== "string" || !knownWorkflows.has(workflow)))) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} has invalid workflows`);
				if (phase.cwd !== undefined && (typeof phase.cwd !== "string" || isAbsolute(phase.cwd))) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} has an unsafe cwd`);
				const phaseCwd = resolve(cwd, phase.cwd ?? ".");
				if (relative(resolve(cwd), phaseCwd).startsWith("..") || isAbsolute(relative(resolve(cwd), phaseCwd))) throw new ControlPlaneError(`Wayfinder verification phase ${phase.id} cwd escapes the repository`);
				return { id: phase.id, command: phase.command, args: phase.args ?? [], required: phase.required !== false, workflows: phase.workflows ? [...phase.workflows] : ["implement", "audit"], cwd: phase.cwd ?? ".", resolvedCwd: phaseCwd, description: typeof phase.description === "string" ? phase.description : undefined };
			});
			const fingerprint = createHash("sha256").update(stableSerialize({ version: schemaVersion, phases: normalized.map(({ resolvedCwd, ...phase }) => phase) })).digest("hex");
			return { path, source: relative(cwd, path) || relativePath, schemaVersion, fingerprint, phases: normalized };
		} catch (error) {
			if (error?.code === "ENOENT") continue;
			throw error;
		}
	}
	return discoverRepositoryVerification(cwd);
}

async function discoverRepositoryVerification(cwd) {
	const phases = [];
	const justfile = resolve(cwd, "Justfile");
	const lowerJustfile = resolve(cwd, "justfile");
	let justSource;
	for (const path of [justfile, lowerJustfile]) {
		try { justSource = await readFile(path, "utf8"); break; } catch (error) { if (error?.code !== "ENOENT") throw error; }
	}
	const recipes = new Set((justSource?.match(/^[ \t]*([A-Za-z][A-Za-z0-9_-]*)[ \t]*(?:[^:#\n]*)?:/gm) ?? []).map((line) => line.trim().split(/\s|:/, 1)[0]));
	if (recipes.has("arch")) phases.push({ id: "repository_architecture", command: "just", args: ["arch"], required: true, workflows: ["implement", "audit"], cwd: ".", description: "Repository-owned architecture check" });
	if (recipes.has("audit")) phases.push({ id: "repository_audit", command: "just", args: ["audit"], required: false, workflows: ["audit"], cwd: ".", description: "Repository-owned architecture audit advisory" });
	if (phases.length === 0) {
		try {
			const packageJson = JSON.parse(await readFile(resolve(cwd, "package.json"), "utf8"));
			if (typeof packageJson?.scripts?.check === "string") phases.push({ id: "package_check", command: "npm", args: ["run", "check"], required: true, workflows: ["implement", "audit"], cwd: ".", description: "Repository package check" });
			if (typeof packageJson?.scripts?.test === "string") phases.push({ id: "package_tests", command: "npm", args: ["test"], required: true, workflows: ["implement"], cwd: ".", description: "Repository package tests" });
		} catch (error) { if (error?.code !== "ENOENT") throw new ControlPlaneError(`repository package verification discovery failed: ${error.message}`); }
	}
	try {
		await access(resolve(cwd, ".git"));
		if (phases.some((phase) => phase.workflows.includes("audit"))) phases.push({ id: "diff_check", command: "git", args: ["diff", "--check"], required: true, workflows: ["audit", "implement"], cwd: ".", description: "Repository diff whitespace check" });
	} catch (error) { if (error?.code !== "ENOENT") throw error; }
	if (phases.length === 0) return undefined;
	const normalized = phases.map((phase) => ({ ...phase, resolvedCwd: resolve(cwd, phase.cwd) }));
	const fingerprint = createHash("sha256").update(stableSerialize({ version: 1, phases })).digest("hex");
	return { path: undefined, source: "repository conventions", schemaVersion: 1, fingerprint, phases: normalized };
}

function stableSerialize(value) {
	if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(",")}}`;
	return JSON.stringify(value);
}

export function isUnsafeVerificationCommand(command, args) {
	const normalized = `${command} ${args.join(" ")}`.replace(/\s+/g, " ").trim();
	if (isMutatingBash(normalized)) return true;
	if (/(^|\s)(rm|rmdir|mv|cp|install|mkdir|touch|chmod|chown|truncate|dd|tee)(\s|$)/.test(normalized)) return true;
	if (/(^|\s)git\s+(add|commit|merge|rebase|reset|checkout|switch|restore|clean|cherry-pick|apply|mv|rm|pull|push)(\s|$)/.test(normalized)) return true;
	return /(^|\s)(npm|pnpm|yarn|bun)\s+(install|add|remove|uninstall|update|link|publish)(\s|$)/.test(normalized);
}

function verificationPhaseResult(phase, status, extra = {}) {
	return { id: phase.id, status, required: phase.required, command: phase.command, args: phase.args, ...extra };
}

export function formatVerificationResults(verification) {
	const lines = ["# Wayfinder authoritative verification", ""];
	for (const phase of verification?.phases ?? []) {
		const label = phase.status === "passed" ? "PASS" : phase.status === "failed" ? "FAIL" : "NOT_RUN";
		const detail = phase.status === "failed" ? ` — ${phase.error ?? `exit ${phase.exit_code}`}` : phase.status === "not_run" ? ` — ${phase.reason ?? "not configured"}` : "";
		lines.push(`${phase.id}: ${label}${phase.optional === true ? " (optional)" : ""}${detail}`);
	}
	if (verification?.error) lines.push(`configuration: FAIL — ${verification.error}`);
	lines.push("", `overall verification result: ${verification?.overall_result ?? "NOT_RUN"}`, "Report these results exactly. Do not claim checks that are not present. Do not upgrade NOT_RUN to PASS. Do not hide failures or advisories. Do not modify the repository during this final reporting turn.");
	return lines.join("\n");
}

export async function runVerification(cwd, runner, state, onState, onEvidence, now = () => Date.now()) {
	const startedAtMs = now();
	let config;
	try {
		config = await discoverVerificationConfig(cwd);
	} catch (error) {
		const completedAt = new Date(now()).toISOString();
		const verification = { status: "failed", overall_result: "FAIL", started_at: new Date(startedAtMs).toISOString(), completed_at: completedAt, phases: [], error: error instanceof Error ? error.message : String(error) };
		const next = { ...state, verification, verificationState: "failed" };
		onState(next);
		onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, verification, verificationReport: formatVerificationResults(verification) });
		return next;
	}
	if (!config) {
		const verification = { status: "not_configured", overall_result: "NOT_RUN", reason: "no repository verification contract configured", started_at: new Date(startedAtMs).toISOString(), completed_at: new Date(now()).toISOString(), config_path: undefined, contract: undefined, phases: [] };
		const next = { ...state, verification, verificationState: "not_configured" };
		onState(next);
		onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, verification, verificationReport: formatVerificationResults(verification) });
		return next;
	}
	const phases = [];
	const applicable = config.phases.filter((phase) => phase.workflows.includes(state.workflowKind));
	if (state.workflowKind === "audit" && applicable.some((phase) => phase.command && isUnsafeVerificationCommand(phase.command, phase.args))) {
		const verification = { status: "failed", overall_result: "FAIL", reason: "audit verification contract contains an obviously mutating command", config_path: config.path, contract: { source: config.source, schemaVersion: config.schemaVersion, fingerprint: config.fingerprint }, started_at: new Date(startedAtMs).toISOString(), completed_at: new Date(now()).toISOString(), phases: [] };
		const next = { ...state, verification, verificationState: "failed" };
		onState(next); onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, verification, verificationReport: formatVerificationResults(verification) });
		return next;
	}
	for (const phase of applicable) {
		if (!phase.command) {
			phases.push(verificationPhaseResult(phase, "not_run", { optional: !phase.required, reason: "not configured", workflow: state.workflowKind, cwd: phase.resolvedCwd }));
			continue;
		}
		const phaseStartedMs = now();
		const command = [phase.command, ...phase.args];
		try {
			const result = await runner.run(phase.command, phase.args, phase.resolvedCwd);
			const completedMs = now();
			phases.push(verificationPhaseResult(phase, result.code === 0 ? "passed" : "failed", { optional: !phase.required, workflow: state.workflowKind, cwd: phase.resolvedCwd, stdout: result.stdout, stderr: result.stderr, exit_code: result.code, started_at: new Date(phaseStartedMs).toISOString(), completed_at: new Date(completedMs).toISOString(), elapsed_ms: Math.max(0, completedMs - phaseStartedMs), ...(result.code === 0 ? {} : { error: `exit ${result.code}` }) }));
		} catch (error) {
			const completedMs = now();
			phases.push(verificationPhaseResult(phase, "failed", { optional: !phase.required, workflow: state.workflowKind, cwd: phase.resolvedCwd, started_at: new Date(phaseStartedMs).toISOString(), completed_at: new Date(completedMs).toISOString(), elapsed_ms: Math.max(0, completedMs - phaseStartedMs), error: error instanceof Error ? error.message : String(error) }));
		}
	}
	const requiredFailures = phases.filter((phase) => phase.required && phase.status === "failed");
	const requiredNotRun = phases.filter((phase) => phase.required && phase.status === "not_run");
	const verification = { status: requiredFailures.length ? "failed" : requiredNotRun.length || applicable.length === 0 ? "unverified" : "completed", overall_result: requiredFailures.length ? "FAIL" : requiredNotRun.length || applicable.length === 0 ? "NOT_RUN" : "PASS", reason: requiredFailures.length ? "required verification phase failed" : requiredNotRun.length || applicable.length === 0 ? "required verification phase did not run or no phase applies" : undefined, config_path: config.path, contract: { source: config.source, schemaVersion: config.schemaVersion, fingerprint: config.fingerprint }, started_at: new Date(startedAtMs).toISOString(), completed_at: new Date(now()).toISOString(), phases };
	const next = { ...state, verification, verificationState: verification.status };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, verification, verificationReport: formatVerificationResults(verification) });
	return next;
}

const output = (result) => [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
const parseJson = (result, label) => {
	if (result.code !== 0) throw new ControlPlaneError(`${label} failed (exit ${result.code}): ${output(result)}`);
	try { return JSON.parse(result.stdout); } catch { throw new ControlPlaneError(`${label} returned non-JSON output: ${output(result)}`); }
};

export function normalizeWords(value) {
	return String(value ?? "")
		.toLowerCase()
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
}

export function parseOrientationInventory(inventory) {
	if (!inventory || typeof inventory !== "object" || Array.isArray(inventory)) {
		throw new ControlPlaneError("Sextant architectural orientation returned a malformed JSON object");
	}
	for (const field of ["concepts", "architectures", "rule_details"]) {
		if (inventory[field] !== undefined && !Array.isArray(inventory[field])) {
			throw new ControlPlaneError(`Sextant architectural orientation field ${field} is not an array`);
		}
	}
	return {
		...inventory,
		concepts: inventory.concepts ?? [],
		architectures: inventory.architectures ?? [],
		rule_details: inventory.rule_details ?? [],
	};
}

function tokenEquivalent(left, right) {
	if (left === right) return true;
	const singular = (value) => value.endsWith("ies") ? `${value.slice(0, -3)}y` : value.endsWith("es") ? value.slice(0, -2) : value.endsWith("s") ? value.slice(0, -1) : value;
	return singular(left) === singular(right);
}

function containsWholePhrase(intentWords, phraseWords) {
	if (phraseWords.length === 0 || phraseWords.length > intentWords.length) return false;
	for (let index = 0; index <= intentWords.length - phraseWords.length; index += 1) {
		if (phraseWords.every((word, offset) => tokenEquivalent(word, intentWords[index + offset]))) return true;
	}
	return false;
}

export function selectDirectConcepts(intent, inventory, cap = DIRECT_CONCEPT_CAP) {
	const intentWords = normalizeWords(intent);
	const candidates = [];
	for (const concept of inventory?.concepts ?? []) {
		if (!concept || typeof concept.id !== "string") continue;
		const idWords = normalizeWords(concept.id);
		const titleWords = normalizeWords(concept.title);
		const idMatch = containsWholePhrase(intentWords, idWords);
		const titleMatch = containsWholePhrase(intentWords, titleWords);
		if (!idMatch && !titleMatch) continue;
		const sourceField = idMatch ? "id" : "title";
		candidates.push({
			id: concept.id,
			title: typeof concept.title === "string" ? concept.title : concept.id,
			score: idMatch ? 0 : 1,
			match: { sourceField, reason: idMatch ? `whole-token Concept ID match: ${concept.id}` : `whole-token Concept title match: ${concept.title}` },
		});
	}
	candidates.sort((left, right) => left.score - right.score || left.id.localeCompare(right.id));
	return candidates.slice(0, cap);
}

function selectVocabularyMatches(intent, items, cap, kind) {
	const intentWords = normalizeWords(intent);
	const candidates = [];
	for (const item of items ?? []) {
		if (!item || typeof item.id !== "string") continue;
		const idMatch = containsWholePhrase(intentWords, normalizeWords(item.id));
		const titleMatch = containsWholePhrase(intentWords, normalizeWords(item.title));
		if (!idMatch && !titleMatch) continue;
		const sourceField = idMatch ? "id" : "title";
		candidates.push({
			id: item.id,
			title: typeof item.title === "string" ? item.title : item.id,
			score: idMatch ? 0 : 1,
			match: { sourceField, reason: idMatch ? `whole-token ${kind} ID match: ${item.id}` : `whole-token ${kind} title match: ${item.title}` },
		});
	}
	return candidates.sort((left, right) => left.score - right.score || left.id.localeCompare(right.id)).slice(0, cap);
}

export function selectDirectArchitectures(intent, inventory, cap = DIRECT_ARCHITECTURE_CAP) {
	return selectVocabularyMatches(intent, inventory?.architectures, cap, "architecture");
}

const RULE_TITLE_STOPWORDS = new Set(["a", "an", "and", "are", "be", "by", "for", "from", "in", "is", "may", "must", "not", "of", "on", "or", "the", "to", "use", "with"]);

function ruleTitleFrequencies(rules) {
	const frequencies = new Map();
	for (const rule of rules ?? []) {
		for (const token of new Set(normalizeWords(rule?.title))) {
			if (RULE_TITLE_STOPWORDS.has(token)) continue;
			frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
		}
	}
	return Object.fromEntries([...frequencies.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function ruleTitleCandidate(intentWords, rule, frequencies) {
	const titleWords = normalizeWords(rule.title);
	const titlePhraseMatch = containsWholePhrase(intentWords, titleWords);
	const overlap = [...new Set(titleWords.filter((word) => !RULE_TITLE_STOPWORDS.has(word) && intentWords.includes(word)))];
	const distinctive = overlap.filter((word) => (frequencies[word] ?? 0) === 1 && word.length >= 4);
	if (titlePhraseMatch) return { accepted: true, score: 1, reason: "exact normalized whole-title phrase match", overlap, distinctive };
	if (distinctive.length >= 2) return { accepted: true, score: 2, reason: `multiple distinctive title-token matches: ${distinctive.join(", ")}`, overlap, distinctive };
	return { accepted: false, score: Number.POSITIVE_INFINITY, reason: overlap.length ? `rejected: title overlap lacks an exact phrase or two distinctive repository tokens (${overlap.join(", ")})` : "rejected: no declared rule vocabulary match", overlap, distinctive };
}

export function analyzeDirectRules(intent, inventory, cap = DIRECT_RULE_CAP) {
	const intentWords = normalizeWords(intent);
	const frequencies = ruleTitleFrequencies(inventory?.rule_details);
	const candidates = [];
	for (const rule of inventory?.rule_details ?? []) {
		if (!rule || typeof rule.id !== "string") continue;
		const idMatch = containsWholePhrase(intentWords, normalizeWords(rule.id));
		const title = ruleTitleCandidate(intentWords, rule, frequencies);
		if (!idMatch && !title.accepted) {
			candidates.push({ id: rule.id, title: typeof rule.title === "string" ? rule.title : rule.id, selected: false, score: Number.isFinite(title.score) ? title.score : null, match: { sourceField: "title", reason: title.reason } });
			continue;
		}
		candidates.push({ id: rule.id, title: typeof rule.title === "string" ? rule.title : rule.id, selected: true, score: idMatch ? 0 : title.score, match: { sourceField: idMatch ? "id" : "title", reason: idMatch ? `whole-token rule ID match: ${rule.id}` : title.reason } });
	}
	const selected = candidates.filter((candidate) => candidate.selected).sort((left, right) => left.score - right.score || left.id.localeCompare(right.id));
	return { selected: selected.slice(0, cap), rejected: candidates.filter((candidate) => !candidate.selected).sort((left, right) => left.id.localeCompare(right.id)), frequencies, truncated: selected.length > cap };
}

export function selectDirectRules(intent, inventory, cap = DIRECT_RULE_CAP) {
	return analyzeDirectRules(intent, inventory, cap).selected;
}

function deriveRuleFamilies(rules) {
	const groups = new Map();
	for (const rule of rules ?? []) {
		const match = typeof rule?.id === "string" ? rule.id.match(/^([A-Za-z]+)(\d+)$/) : undefined;
		if (!match) continue;
		const existing = groups.get(match[1]) ?? [];
		existing.push({ ...rule, numericSuffix: match[2] });
		groups.set(match[1], existing);
	}
	return [...groups.entries()]
		.filter(([, members]) => new Set(members.map((member) => member.id)).size >= 2 && new Set(members.map((member) => member.numericSuffix)).size >= 2)
		.map(([id, members]) => ({ id, rules: members.sort((left, right) => left.id.localeCompare(right.id)), reason: `derived from ${members.length} repository-declared alphabetic-prefix/numeric-suffix rule IDs` }))
		.sort((left, right) => left.id.localeCompare(right.id));
}

export function selectRuleFamilies(intent, rules, cap = MATCHED_RULE_FAMILY_CAP) {
	const intentWords = normalizeWords(intent);
	return deriveRuleFamilies(rules).filter((family) => containsWholePhrase(intentWords, normalizeWords(family.id))).slice(0, cap).map((family) => ({
		...family,
		match: { sourceField: "derived_rule_id_family", reason: `whole-token rule family match: ${family.id}` },
	}));
}

export function deriveRuleFamilyCandidates(rules) {
	return deriveRuleFamilies(rules);
}

function conceptFromInventory(inventory, id) {
	return (inventory?.concepts ?? []).find((concept) => concept?.id === id);
}

function architectureMembership(inventory, conceptId) {
	return (inventory?.architectures ?? [])
		.filter((architecture) => [...(architecture.direct_concepts ?? []), ...(architecture.transitive_concepts ?? [])].some((item) => (typeof item === "string" ? item : item?.id) === conceptId))
		.sort((left, right) => String(left.id).localeCompare(String(right.id)));
}

function architectureConceptIds(architecture) {
	return [...(architecture?.direct_concepts ?? []), ...(architecture?.transitive_concepts ?? [])].map((item) => typeof item === "string" ? item : item?.id).filter(Boolean);
}

function collectRelatedConceptIds(inventory, selected, explanations, cap = RELATED_CONCEPT_CAP) {
	const selectedIds = new Set(selected.map((concept) => concept.id));
	const candidates = new Map();
	const add = (id, reason) => {
		if (typeof id !== "string" || selectedIds.has(id) || !conceptFromInventory(inventory, id) || candidates.has(id)) return;
		candidates.set(id, reason);
	};
	for (const explanation of explanations) {
		for (const direction of ["outgoing", "incoming"]) {
			for (const relationship of explanation.relationships?.[direction] ?? []) {
				for (const key of ["id", "concept_id", "conceptId", "target", "source"]) {
					const value = relationship?.[key];
					if (typeof value === "string") add(value, `explicit ${direction} Sextant relationship from ${explanation.id}`);
					if (value && typeof value === "object" && typeof value.id === "string") add(value.id, `explicit ${direction} Sextant relationship from ${explanation.id}`);
				}
			}
		}
		const architectures = explanation.architectures?.length ? explanation.architectures : architectureMembership(inventory, explanation.id);
		for (const architecture of architectures) {
			const architectureId = architecture?.id;
			const inventoryArchitecture = (inventory?.architectures ?? []).find((item) => item?.id === architectureId);
			for (const id of [...(inventoryArchitecture?.direct_concepts ?? []), ...(inventoryArchitecture?.transitive_concepts ?? [])]) {
				add(id, `Sextant architecture membership: ${architectureId}`);
			}
		}
	}
	return [...candidates.entries()].sort(([left], [right]) => left.localeCompare(right)).slice(0, cap).map(([id, reason]) => ({ id, reason }));
}

function projectConcept(concept, explanation) {
	const identity = explanation?.identity ?? {};
	const summary = explanation?.summary?.text ?? concept?.summary ?? "Not supplied by Sextant.";
	const architectures = (explanation?.architectures ?? []).map((item) => item?.id).filter(Boolean);
	const mappings = (explanation?.realization?.mappings ?? []).map((item) => item?.value).filter(Boolean);
	const files = (explanation?.realization?.files ?? []).map((item) => item?.path).filter(Boolean);
	return {
		id: explanation?.target?.id ?? concept?.id,
		title: identity.title ?? concept?.title ?? concept?.id,
		responsibility: summary,
		architectures: [...new Set(architectures)].sort(),
		realization: [...new Set([...mappings, ...files])].sort(),
		relationships: [
			...(explanation?.relationships?.outgoing ?? []).map((item) => `outgoing ${item?.kind ?? "relationship"} ${item?.target ?? item?.id ?? item?.concept_id ?? "(unspecified)"}`),
			...(explanation?.relationships?.incoming ?? []).map((item) => `incoming ${item?.kind ?? "relationship"} ${item?.source ?? item?.id ?? item?.concept_id ?? "(unspecified)"}`),
		].sort(),
		documents: (explanation?.documents ?? []).map((item) => item?.path).filter(Boolean).sort(),
	};
}

function projectArchitecture(architecture, explanation) {
	const identity = explanation?.identity ?? {};
	const composition = explanation?.composition ?? {};
	const concepts = [...(composition.direct_concepts ?? []), ...(composition.transitive_concepts ?? [])]
		.map((item) => typeof item === "string" ? item : item?.id).filter(Boolean);
	const relationships = (explanation?.relationships ?? []).map((item) => {
		if (!item || typeof item !== "object") return undefined;
		return `${item.from ?? "(unspecified)"} ${item.type ?? "relates to"} ${item.to ?? "(unspecified)"}`;
	}).filter(Boolean).sort();
	const realization = (explanation?.realization ?? []).flatMap((item) => {
		const value = item?.realization ?? item;
		return [...(value?.mappings ?? []), ...(value?.files ?? [])].map((entry) => typeof entry === "string" ? entry : entry?.value ?? entry?.path).filter(Boolean);
	});
	return {
		id: explanation?.target?.id ?? architecture?.id,
		title: identity.title ?? architecture?.title ?? architecture?.id,
		responsibility: explanation?.summary?.text ?? architecture?.summary ?? "Not supplied by Sextant.",
		concepts: [...new Set(concepts)].sort(),
		relationships: [...new Set(relationships)],
		realization: [...new Set(realization)].sort(),
		documents: (explanation?.documents ?? []).map((item) => item?.path).filter(Boolean).sort(),
	};
}

function boundedFamilyRules(family, intent, cap = RULE_FAMILY_RULE_CAP) {
	const intentWords = new Set(normalizeWords(intent));
	const ranked = family.rules.map((rule) => {
		const overlap = normalizeWords(rule.title).filter((word) => !RULE_TITLE_STOPWORDS.has(word) && intentWords.has(word));
		return { ...rule, overlap, rank: overlap.length ? 0 : 1 };
	}).sort((left, right) => left.rank - right.rank || right.overlap.length - left.overlap.length || left.id.localeCompare(right.id));
	return { rules: ranked.slice(0, cap), truncated: ranked.length > cap };
}

function boundedProjection(value, maxBytes = ORIENTATION_PROJECTION_MAX_BYTES) {
	const full = value.join("\n");
	const bytes = Buffer.from(full, "utf8");
	if (bytes.byteLength <= maxBytes) return { text: full, truncated: false };
	const marker = "\n[orientation projection truncated deterministically]";
	const text = new TextDecoder().decode(bytes.subarray(0, Math.max(0, maxBytes - Buffer.byteLength(marker)))) + marker;
	return { text, truncated: true };
}

export function buildArchitecturalOrientationProjection(intent, orientation, maxBytes = ORIENTATION_PROJECTION_MAX_BYTES) {
	const direct = orientation.directConcepts ?? [];
	const related = orientation.relatedConcepts ?? [];
	const architectures = orientation.directArchitectures ?? [];
	const rules = orientation.directRules ?? [];
	const families = orientation.ruleFamilies ?? [];
	const structural = orientation.structuralContext ?? [];
	const lines = ["# Wayfinder architectural orientation", "", "This orientation was resolved deterministically from the exact task intent using repository-declared Sextant architecture metadata."];
	if (direct.length === 0 && architectures.length === 0 && rules.length === 0 && families.length === 0) lines.push("", "No repository-declared architectural vocabulary matched deterministically; do not invent Concept, architecture, or rule IDs.");
	lines.push("", "Directly matched Concepts:");
	if (direct.length === 0) lines.push("- none (no direct repository-declared Concepts matched deterministically; do not invent Concept or architecture IDs)");
	for (const concept of direct) {
		lines.push(`- ${concept.id} (${concept.title})`, `  match: ${concept.match.reason}`, `  responsibility: ${concept.responsibility || "Not supplied by Sextant."}`, `  containing architecture: ${concept.architectures.length ? concept.architectures.join(", ") : "none supplied"}`, "  realization:", ...(concept.realization.length ? concept.realization.map((path) => `    - ${path}`) : ["    - none supplied"]));
		for (const document of concept.documents) lines.push(`  document: ${document}`);
	}
	lines.push("", "Related Concepts:");
	if (related.length === 0) lines.push("- none");
	for (const concept of related) lines.push(`- ${concept.id} (${concept.title})`, `  reason: ${concept.reason}`, `  responsibility: ${concept.responsibility || "Not supplied by Sextant."}`);
	lines.push("", "Directly matched architectures:");
	if (architectures.length === 0) lines.push("- none");
	for (const architecture of architectures) {
		lines.push(`- ${architecture.id} (${architecture.title})`, `  match: ${architecture.match.reason}`, `  responsibility: ${architecture.responsibility}`);
		if (architecture.concepts.length) lines.push(`  declared Concepts: ${architecture.concepts.join(", ")}`);
		for (const path of architecture.realization) lines.push(`  realization: ${path}`);
	}
	lines.push("", "Directly matched rules:");
	if (rules.length === 0) lines.push("- none");
	for (const rule of rules) lines.push(`- ${rule.id} — ${rule.title}`, `  match: ${rule.match.reason}`);
	lines.push("", "Matched rule families:");
	if (families.length === 0) lines.push("- none");
	for (const family of families) {
		lines.push(`- ${family.id} (${family.reason})`);
		for (const rule of family.relevantRules) lines.push(`  relevant rule: ${rule.id} — ${rule.title}`);
		if (family.truncated) lines.push("  [family rules bounded deterministically]");
	}
	lines.push("", "Structurally related context:");
	if (structural.length === 0) lines.push("- none");
	for (const item of structural) lines.push(`- ${item}`);
	lines.push("", "Relevant relationships:");
	const relationships = [...direct.flatMap((concept) => concept.relationships.map((relationship) => `- ${relationship}`)), ...architectures.flatMap((architecture) => architecture.relationships.map((relationship) => `- ${relationship}`))];
	lines.push(...(relationships.length ? relationships : ["- none supplied"]));
	lines.push("", "Orientation constraints:", "- Begin initial source exploration from the supplied realization paths and ownership boundaries before broad repository search.", "- Do not invent Concept or architecture IDs.", "- Request additional Sextant explanation only if this supplied orientation is insufficient.");
	return boundedProjection(lines, maxBytes);
}

export function buildOrientationProjection(intent, direct, related, maxBytes = ORIENTATION_PROJECTION_MAX_BYTES) {
	return buildArchitecturalOrientationProjection(intent, { directConcepts: direct, relatedConcepts: related }, maxBytes);
}

export function composeGovernedPrompt(orientationProjection, assembledPrompt, repositoryContext, options = {}) {
	if (!orientationProjection) throw new ControlPlaneError("Cannot start a governed semantic turn without harness-owned architectural orientation.");
	const repositorySection = repositoryContext?.presentation ?? (repositoryContext ? renderRepositoryContext(repositoryContext) : undefined);
	const completionReport = options.requireCompletionReport ? `\n\n# Completion report\n\n${GOVERNED_COMPLETION_REPORT_INSTRUCTIONS}` : "";
	return `${orientationProjection}${repositorySection ? `\n\n${repositorySection}` : ""}\n\n# Governing repository prompt\n\n${assembledPrompt}${completionReport}`;
}

export function recoverWorkItem(value, cwd) {
	if (typeof value?.id === "string" && /^WRK-[A-Za-z0-9]+$/.test(value.id)) {
		const workItemDir = typeof value.path === "string" ? resolve(cwd, value.path) : undefined;
		return { workItemId: value.id, workItemDir, seedPath: workItemDir ? resolve(workItemDir, "seed.md") : undefined };
	}
	const change = (value.applied_changes ?? []).find((item) => typeof item.path === "string" && /^docs\/work\/WRK-[A-Za-z0-9-]+?(?:--[^/]+)?\/seed\.md$/.test(item.path));
	if (!change) throw new ControlPlaneError("BRFX output did not identify a canonical Work Item seed");
	const match = change.path.match(/^docs\/work\/(WRK-[A-Za-z0-9-]+?)(?:--[^/]+)?\/seed\.md$/);
	const seedPath = resolve(cwd, change.path);
	return { workItemId: match[1], workItemDir: dirname(seedPath), seedPath };
}

export function fingerprint(intent) { return createHash("sha256").update(intent).digest("hex"); }

function sameIntent(state, intent) { return state?.intentFingerprint === fingerprint(intent) && state.intent === intent; }

function ensureWorkflowCompatibility(active, kind, intent) {
	if (!active) return;
	if (active.status === "completed") return;
	if (!sameIntent(active, intent)) throw new ControlPlaneError("An unresolved workflow already exists; retry its exact intent or start a new Pi session.");
	if (active.workflowKind !== "work" && active.workflowKind !== kind) {
		throw new ControlPlaneError(`An unresolved /${active.workflowKind} workflow is active; finish or abandon it before starting /${kind}.`);
	}
}

export async function establishWork(intent, cwd, runner, active, onState, onEvidence, workflowKind = "work", timing) {
	if (intent.trim().length === 0) throw new ControlPlaneError(`/${workflowKind} requires human intent`);
	ensureWorkflowCompatibility(active, workflowKind, intent);
	if (active && active.status !== "completed" && sameIntent(active, intent)) {
		const reusableTiming = active.workflowKind === workflowKind && active.timing?.status === "active" ? active.timing : timing;
		const reused = { ...active, workflowKind, timing: reusableTiming, mutationPolicy: MUTATION_POLICIES[workflowKind.toUpperCase()] ?? MUTATION_POLICIES.WORK, retryDecision: "reused" };
		onState(reused);
		onEvidence({ commandKind: workflowKind, intent, intentFingerprint: reused.intentFingerprint, workItemId: reused.workItemId, seedPath: reused.seedPath, retryDecision: "reused", mutationPolicy: reused.mutationPolicy });
		return reused;
	}

	const tempRoot = await mkdtemp(join(tmpdir(), "pi-brfx-seed-"));
	try {
		const seed = join(tempRoot, "seed.md");
		await writeFile(seed, ensureFinalNewline(intent), "utf8");
		const slug = `implement-${fingerprint(intent).slice(0, 16)}`;
		const args = ["work", "new", slug, "--seed", seed, "--root", cwd, "--format", "json"];
		const result = await runner.run("brfx", args, cwd);
		const item = recoverWorkItem(parseJson(result, "BRFX Work Item creation"), cwd);
		const state = {
			workflowKind,
			repositoryRoot: cwd,
			status: "unresolved",
			intent,
			intentFingerprint: fingerprint(intent),
			...item,
			promptId: undefined,
			orientationState: "pending",
			assemblyState: "pending",
			transitionState: "pending",
			timing,
			mutationPolicy: MUTATION_POLICIES[workflowKind.toUpperCase()] ?? MUTATION_POLICIES.WORK,
			retryDecision: "created",
		};
		// This callback is deliberately before orientation: BRFX identity is durable immediately.
		onState(state);
		onEvidence({ commandKind: workflowKind, intent, intentFingerprint: state.intentFingerprint, workItemId: item.workItemId, workItemDir: item.workItemDir, seedPath: item.seedPath, brfx: { command: ["brfx", ...args], result }, retryDecision: "created", mutationPolicy: state.mutationPolicy });
		return state;
	} finally { await rm(tempRoot, { recursive: true, force: true }); }
}

export async function restoreWork(active, kind, promptId) {
	if (!active?.workItemId || !active.seedPath || active.status === "completed") {
		throw new ControlPlaneError(`/${kind} requires an active BRFX Work Item; run /work <intent> first.`);
	}
	if (active.workflowKind !== "work" && active.workflowKind !== kind) {
		throw new ControlPlaneError(`An unresolved /${active.workflowKind} workflow is active; finish or abandon it before starting /${kind}.`);
	}
	return { ...active, workflowKind: kind, promptId, mutationPolicy: MUTATION_POLICIES[kind.toUpperCase()] };
}

export async function orientWithSextant(cwd, runner, state, onState, onEvidence) {
	if (state.orientationState === "succeeded" && state.orientationIntentFingerprint === state.intentFingerprint && state.orientationProjection) {
		return state;
	}
	const config = await discoverSextantConfig(cwd);
	const args = ["explain", "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"];
	const result = await runner.run("sextant", args, cwd);
	const inventory = parseOrientationInventory(parseJson(result, "Sextant architectural orientation"));
	const directMatches = selectDirectConcepts(state.intent, inventory);
	const directArchitectureMatches = selectDirectArchitectures(state.intent, inventory);
	const ruleAnalysis = analyzeDirectRules(state.intent, inventory);
	const directRuleMatches = ruleAnalysis.selected;
	const matchedRuleFamilies = selectRuleFamilies(state.intent, inventory.rule_details);
	const explanations = [];
	for (const match of directMatches) {
		const conceptArgs = ["explain", "concept", match.id, "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"];
		const conceptResult = await runner.run("sextant", conceptArgs, cwd);
		const explanation = parseJson(conceptResult, `Sextant Concept explanation ${match.id}`);
		explanations.push({ id: match.id, result: conceptResult, ...explanation });
	}
	const direct = directMatches.map((match, index) => {
		const projected = projectConcept(conceptFromInventory(inventory, match.id), explanations[index]);
		if (projected.architectures.length === 0) projected.architectures = architectureMembership(inventory, match.id).map((architecture) => architecture.id);
		return { ...projected, match: match.match, score: match.score };
	});
	const relatedMatches = collectRelatedConceptIds(inventory, directMatches, explanations);
	const related = relatedMatches.map((match) => ({ ...projectConcept(conceptFromInventory(inventory, match.id), {}), reason: match.reason }));
	const architectureExplanations = [];
	for (const match of directArchitectureMatches) {
		const architectureArgs = ["explain", "architecture", match.id, "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"];
		const architectureResult = await runner.run("sextant", architectureArgs, cwd);
		const explanation = parseJson(architectureResult, `Sextant architecture explanation ${match.id}`);
		architectureExplanations.push({ id: match.id, result: architectureResult, ...explanation });
	}
	const directArchitectures = directArchitectureMatches.map((match, index) => ({
		...projectArchitecture((inventory.architectures ?? []).find((architecture) => architecture?.id === match.id), architectureExplanations[index]),
		match: match.match,
		score: match.score,
	}));
	const familyProjections = matchedRuleFamilies.map((family) => {
		const bounded = boundedFamilyRules(family, state.intent);
		return { ...family, relevantRules: bounded.rules, truncated: bounded.truncated };
	});
	const structuralContext = [];
	for (const architecture of directArchitectures) {
		for (const conceptId of architecture.concepts) structuralContext.push(`architecture ${architecture.id} declares Concept ${conceptId}`);
	}
	for (const family of familyProjections) structuralContext.push(`rule family ${family.id} is established by ${family.rules.length} declared rule IDs`);
	const projection = buildArchitecturalOrientationProjection(state.intent, {
		directConcepts: direct,
		relatedConcepts: related,
		directArchitectures,
		directRules: directRuleMatches,
		ruleFamilies: familyProjections,
		structuralContext: [...new Set(structuralContext)].sort(),
	});
	const next = {
		...state,
		orientationState: "succeeded",
		orientationIntentFingerprint: state.intentFingerprint,
		sextantConfig: config,
		orientationInventory: inventory,
		directConceptIds: direct.map((concept) => concept.id),
		conceptMatchReasons: Object.fromEntries(direct.map((concept) => [concept.id, { ...concept.match, score: concept.score }])),
		directArchitectureIds: directArchitectures.map((architecture) => architecture.id),
		architectureMatchReasons: Object.fromEntries(directArchitectures.map((architecture) => [architecture.id, { ...architecture.match, score: architecture.score }])),
		directRuleIds: directRuleMatches.map((rule) => rule.id),
		ruleMatchReasons: Object.fromEntries(directRuleMatches.map((rule) => [rule.id, { ...rule.match, score: rule.score }])),
		rejectedRuleMatches: ruleAnalysis.rejected,
		ruleTitleTokenFrequencies: ruleAnalysis.frequencies,
		ruleFamilyCandidates: deriveRuleFamilyCandidates(inventory.rule_details).map((family) => ({ id: family.id, ruleIds: family.rules.map((rule) => rule.id), reason: family.reason })),
		matchedRuleFamilies: familyProjections.map((family) => ({ id: family.id, ruleIds: family.rules.map((rule) => rule.id), relevantRuleIds: family.relevantRules.map((rule) => rule.id), truncated: family.truncated, reason: family.reason })),
		structuralExpansions: [...new Set(structuralContext)].sort(),
		targetedArchitectureIds: directArchitectures.map((architecture) => architecture.id),
		relatedConceptIds: related.map((concept) => concept.id),
		relatedConceptReasons: Object.fromEntries(related.map((concept) => [concept.id, concept.reason])),
		containingArchitectureIds: [...new Set(direct.flatMap((concept) => concept.architectures))].sort(),
		orientationProjection: projection.text,
		orientationTruncated: projection.truncated,
	};
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, orientation: {
		command: ["sextant", ...args], result,
		inventory,
		selectedDirectConcepts: direct.map((concept) => ({ id: concept.id, match: concept.match, score: concept.score })),
		relatedConcepts: related.map((concept) => ({ id: concept.id, reason: concept.reason })),
		targetedConcepts: explanations.map(({ id, result: targetedResult, ...json }) => ({ id, command: ["sextant", "explain", "concept", id, "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"], result: targetedResult, json })),
		targetedArchitectures: architectureExplanations.map(({ id, result: targetedResult, ...json }) => ({ id, command: ["sextant", "explain", "architecture", id, "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"], result: targetedResult, json })),
		directArchitectures: directArchitectures.map(({ id, title, match, score, responsibility, concepts, realization }) => ({ id, title, match, score, responsibility, concepts, realization })),
		directRules: directRuleMatches,
		rejectedRules: ruleAnalysis.rejected,
		ruleTitleTokenFrequencies: ruleAnalysis.frequencies,
		ruleMatchTruncated: ruleAnalysis.truncated,
		ruleFamilyCandidates: deriveRuleFamilyCandidates(inventory.rule_details).map((family) => ({ id: family.id, ruleIds: family.rules.map((rule) => rule.id), reason: family.reason })),
		matchedRuleFamilies: familyProjections.map((family) => ({ id: family.id, reason: family.reason, ruleIds: family.rules.map((rule) => rule.id), relevantRuleIds: family.relevantRules.map((rule) => rule.id), truncated: family.truncated })),
		structuralExpansions: [...new Set(structuralContext)].sort(),
		projection: projection.text,
		truncated: projection.truncated,
	}, mutationPolicy: state.mutationPolicy });
	return next;
}

export async function assemblePrompt(promptId, cwd, runner, state, onState, onEvidence) {
	if (!promptId || !/^[a-z0-9][a-z0-9_-]*$/.test(promptId)) throw new ControlPlaneError("/assemble requires a valid lowercase Sextant prompt ID");
	const config = state.sextantConfig ?? await discoverSextantConfig(cwd);
	const args = ["prompt", "assemble", promptId, "--seed", state.seedPath, "--root", cwd, ...(config ? ["--config", config] : [])];
	const result = await runner.run("sextant", args, cwd);
	if (result.code !== 0) throw new ControlPlaneError(`Sextant prompt assembly failed (exit ${result.code}): ${output(result)}`);
	if (!result.stdout) throw new ControlPlaneError("Sextant prompt assembly returned an empty prompt");
	const next = { ...state, promptId, assemblyState: "succeeded", assembledPromptPath: "stdout" };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, promptId, assembly: { command: ["sextant", ...args], result: { ...result, stdout: "[assembled prompt delivered to Pi]" }, promptPath: "stdout" }, mutationPolicy: state.mutationPolicy });
	return { state: next, prompt: result.stdout };
}

export async function transitionToGovernedTurn(prompt, state, transitioner, onState, onEvidence, agentExecution) {
	const requireCompletionReport = state.workflowKind === "implement" || (state.workflowKind === "adr" && state.adrAuthoring === true);
	const governedPrompt = composeGovernedPrompt(state.orientationProjection, prompt, state.repositoryContext, { requireCompletionReport });
	const transitionAt = new Date().toISOString();
	const governedTask = createGovernedTask({
		workflowKind: state.workflowKind,
		repositoryRoot: state.repositoryRoot ?? "(current repository)",
		workItem: { workItemId: state.workItemId, workItemDir: state.workItemDir, repositoryRoot: state.repositoryRoot },
		intent: state.intent ?? "(intent unavailable in legacy transition state)",
		intentFingerprint: state.intentFingerprint,
		canonicalSeed: state.seedPath,
		governingPrompt: prompt,
		architecturalOrientation: { projection: state.orientationProjection, directConceptIds: state.directConceptIds, directArchitectureIds: state.directArchitectureIds, directRuleIds: state.directRuleIds, matchedRuleFamilies: state.matchedRuleFamilies },
		repositoryContext: state.repositoryContext,
		workContext: state.workContext ?? state.workItem,
		mutationPolicy: state.mutationPolicy,
		verificationPolicy: state.verification,
		evidenceRefs: [],
	});
	await (agentExecution ? agentExecution.start({ ...governedTask, governingMessage: governedPrompt }) : transitioner.sendUserMessage(governedPrompt, { deliverAs: "followUp", expandPromptTemplates: false }));
	const next = { ...state, governedTask, status: "verification_pending", workflowState: "verification_pending", implementationState: "complete", verificationState: "pending", verification: { status: "pending", overall_result: "NOT_RUN", phases: [] }, transitionState: "succeeded", transitionAt, governedMessageComposed: true, mutationPolicy: state.workflowKind === "implement" ? MUTATION_POLICIES.IMPLEMENT : state.mutationPolicy };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, promptId: state.promptId, transition: { status: "succeeded", timestamp: transitionAt, orientationFirst: true, orientationBytes: Buffer.byteLength(state.orientationProjection), assembledPromptBytes: Buffer.byteLength(prompt), agentAdapter: agentExecution?.name ?? "pi" }, governedMessageComposed: true, governedTask, mutationPolicy: next.mutationPolicy });
	return next;
}

export function isMutatingBash(command) {
	const normalized = command.replace(/\s+/g, " ").trim();
	if (/(^|\s)(rm|rmdir|mv|cp|install|mkdir|touch|chmod|chown|truncate|dd|tee)(\s|$)/.test(normalized)) return true;
	if (/(^|\s)(sed|perl)\s+[^\n]*(?:-i|--in-place)/.test(normalized)) return true;
	if (/(^|\s)git\s+(add|commit|merge|rebase|reset|checkout|switch|restore|clean|cherry-pick|apply|mv|rm|am|pull|push)(\s|$)/.test(normalized)) return true;
	if (/(^|[^<])>>?\s*[^&|;]+/.test(command) || /\b(?:>|\|)\s*tee\b/.test(command)) return true;
	return /(^|\s)(npm|pnpm|yarn|bun)\s+(install|add|remove|uninstall|update|link|publish)(\s|$)/.test(normalized);
}
