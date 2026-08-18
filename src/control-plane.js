import { createHash } from "node:crypto";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export class ControlPlaneError extends Error {}

export const MUTATION_POLICIES = {
	WORK: "work-closed",
	ASSEMBLE: "assemble-closed",
	IMPLEMENT: "implement-open-after-transition",
	AUDIT: "audit-read-only",
	AMEND: "amend-closed",
};

export function workItemAssociation(state) {
	if (!state?.workItemId || !state.seedPath) return undefined;
	return {
		workItemId: state.workItemId,
		workItemDir: state.workItemDir,
		seedPath: state.seedPath,
		intent: state.intent,
		intentFingerprint: state.intentFingerprint,
		workflowKind: state.workflowKind,
	};
}

function compareWorkItemIds(left, right) {
	const leftId = String(left.workItemId);
	const rightId = String(right.workItemId);
	return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

export function restoreControlPlaneState(entries) {
	let activeWorkflow;
	let lastCompletedWorkItem;
	for (const entry of entries ?? []) {
		if (entry?.type !== "custom" || entry.customType !== "brfx-sextant-control-plane-state") continue;
		const data = entry.data;
		if (!data || typeof data !== "object") continue;
		const hasEnvelope = Object.hasOwn(data, "activeWorkflow") || Object.hasOwn(data, "lastCompletedWorkItem");
		if (hasEnvelope) {
			activeWorkflow = data.activeWorkflow;
			if (workItemAssociation(data.lastCompletedWorkItem) && (!lastCompletedWorkItem || compareWorkItemIds(data.lastCompletedWorkItem, lastCompletedWorkItem) >= 0)) {
				lastCompletedWorkItem = data.lastCompletedWorkItem;
			}
			if (data.status === "completed" && workItemAssociation(data) && (!lastCompletedWorkItem || compareWorkItemIds(data, lastCompletedWorkItem) >= 0)) {
				lastCompletedWorkItem = data;
			}
			continue;
		}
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
	if (activeWorkflow?.status === "unresolved" && workItemAssociation(activeWorkflow)) {
		return { source: "active-workflow", workItem: workItemAssociation(activeWorkflow) };
	}
	if (workItemAssociation(lastCompletedWorkItem)) {
		return { source: "completed-workflow", workItem: workItemAssociation(lastCompletedWorkItem) };
	}
	throw new ControlPlaneError("/amend could not resolve an associated BRFX Work Item; no active or completed Work Item is available.");
}

export async function discoverLatestWorkItem(cwd) {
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

const output = (result) => [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
const parseJson = (result, label) => {
	if (result.code !== 0) throw new ControlPlaneError(`${label} failed (exit ${result.code}): ${output(result)}`);
	try { return JSON.parse(result.stdout); } catch { throw new ControlPlaneError(`${label} returned non-JSON output: ${output(result)}`); }
};

function recoverWorkItem(value, cwd) {
	const change = (value.applied_changes ?? []).find((item) => typeof item.path === "string" && /^docs\/work\/WRK-[^/]+\/seed\.md$/.test(item.path));
	if (!change) throw new ControlPlaneError("BRFX output did not identify a canonical Work Item seed");
	const match = change.path.match(/^docs\/work\/(WRK-[^/]+)\/seed\.md$/);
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

export async function establishWork(intent, cwd, runner, active, onState, onEvidence, workflowKind = "work") {
	if (intent.trim().length === 0) throw new ControlPlaneError(`/${workflowKind} requires human intent`);
	ensureWorkflowCompatibility(active, workflowKind, intent);
	if (active && active.status === "unresolved" && sameIntent(active, intent)) {
		const reused = { ...active, workflowKind, mutationPolicy: MUTATION_POLICIES[workflowKind.toUpperCase()] ?? MUTATION_POLICIES.WORK, retryDecision: "reused" };
		onState(reused);
		onEvidence({ commandKind: workflowKind, intent, intentFingerprint: reused.intentFingerprint, workItemId: reused.workItemId, seedPath: reused.seedPath, retryDecision: "reused", mutationPolicy: reused.mutationPolicy });
		return reused;
	}

	const tempRoot = await mkdtemp(join(tmpdir(), "pi-brfx-seed-"));
	try {
		const seed = join(tempRoot, "seed.md");
		await writeFile(seed, intent, "utf8");
		const slug = `implement-${fingerprint(intent).slice(0, 16)}`;
		const args = ["work", "new", slug, "--seed", seed, "--root", cwd, "--format", "json"];
		const result = await runner.run("brfx", args, cwd);
		const item = recoverWorkItem(parseJson(result, "BRFX Work Item creation"), cwd);
		const state = {
			workflowKind,
			status: "unresolved",
			intent,
			intentFingerprint: fingerprint(intent),
			...item,
			promptId: undefined,
			orientationState: "pending",
			assemblyState: "pending",
			transitionState: "pending",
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
	const config = await discoverSextantConfig(cwd);
	const args = ["explain", "--root", cwd, ...(config ? ["--config", config] : []), "--format", "json"];
	const result = await runner.run("sextant", args, cwd);
	parseJson(result, "Sextant architectural orientation");
	const next = { ...state, orientationState: "succeeded", sextantConfig: config };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, orientation: { command: ["sextant", ...args], result }, mutationPolicy: state.mutationPolicy });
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

export async function transitionToGovernedTurn(prompt, state, transitioner, onState, onEvidence) {
	await transitioner.sendUserMessage(prompt, { deliverAs: "followUp", expandPromptTemplates: false });
	const next = { ...state, status: "completed", transitionState: "succeeded", mutationPolicy: state.workflowKind === "implement" ? MUTATION_POLICIES.IMPLEMENT : state.mutationPolicy };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, promptId: state.promptId, transition: "succeeded", mutationPolicy: next.mutationPolicy });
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
