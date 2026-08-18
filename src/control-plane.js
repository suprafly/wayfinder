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

export const DIRECT_CONCEPT_CAP = 3;
export const RELATED_CONCEPT_CAP = 2;
export const ORIENTATION_PROJECTION_MAX_BYTES = 12000;
export const TIMED_WORKFLOW_KINDS = new Set(["implement", "audit", "amend"]);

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

function normalizeWords(value) {
	return String(value ?? "")
		.toLowerCase()
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
}

function containsWholePhrase(intentWords, phraseWords) {
	if (phraseWords.length === 0 || phraseWords.length > intentWords.length) return false;
	for (let index = 0; index <= intentWords.length - phraseWords.length; index += 1) {
		if (phraseWords.every((word, offset) => word === intentWords[index + offset])) return true;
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

function conceptFromInventory(inventory, id) {
	return (inventory?.concepts ?? []).find((concept) => concept?.id === id);
}

function architectureMembership(inventory, conceptId) {
	return (inventory?.architectures ?? [])
		.filter((architecture) => [...(architecture.direct_concepts ?? []), ...(architecture.transitive_concepts ?? [])].includes(conceptId))
		.sort((left, right) => String(left.id).localeCompare(String(right.id)));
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

function boundedProjection(value, maxBytes = ORIENTATION_PROJECTION_MAX_BYTES) {
	const full = value.join("\n");
	const bytes = Buffer.from(full, "utf8");
	if (bytes.byteLength <= maxBytes) return { text: full, truncated: false };
	const marker = "\n[orientation projection truncated deterministically]";
	const text = new TextDecoder().decode(bytes.subarray(0, Math.max(0, maxBytes - Buffer.byteLength(marker)))) + marker;
	return { text, truncated: true };
}

export function buildOrientationProjection(intent, direct, related, maxBytes = ORIENTATION_PROJECTION_MAX_BYTES) {
	const lines = ["# Wayfinder architectural orientation", "", "This orientation was resolved deterministically from the exact task intent using repository-declared Sextant Concepts.", "", "Directly matched Concepts:"];
	if (direct.length === 0) lines.push("- none (no direct repository-declared Concepts matched deterministically; do not invent Concept or architecture IDs)");
	for (const concept of direct) {
		lines.push(`- ${concept.id} (${concept.title})`, `  match: ${concept.match.reason}`, `  responsibility: ${concept.responsibility || "Not supplied by Sextant."}`, `  containing architecture: ${concept.architectures.length ? concept.architectures.join(", ") : "none supplied"}`, "  realization:", ...(concept.realization.length ? concept.realization.map((path) => `    - ${path}`) : ["    - none supplied"]));
		for (const document of concept.documents) lines.push(`  document: ${document}`);
	}
	lines.push("", "Related Concepts:");
	if (related.length === 0) lines.push("- none");
	for (const concept of related) lines.push(`- ${concept.id} (${concept.title})`, `  reason: ${concept.reason}`, `  responsibility: ${concept.responsibility || "Not supplied by Sextant."}`);
	lines.push("", "Relevant relationships:");
	const relationships = direct.flatMap((concept) => concept.relationships.map((relationship) => `- ${relationship}`));
	lines.push(...(relationships.length ? relationships : ["- none supplied"]));
	lines.push("", "Orientation constraints:", "- Begin initial source exploration from the supplied realization paths and ownership boundaries before broad repository search.", "- Do not invent Concept or architecture IDs.", "- Request additional Sextant explanation only if this supplied orientation is insufficient.");
	return boundedProjection(lines, maxBytes);
}

export function composeGovernedPrompt(orientationProjection, assembledPrompt) {
	if (!orientationProjection) throw new ControlPlaneError("Cannot start a governed semantic turn without harness-owned architectural orientation.");
	return `${orientationProjection}\n\n# Governing repository prompt\n\n${assembledPrompt}`;
}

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

export async function establishWork(intent, cwd, runner, active, onState, onEvidence, workflowKind = "work", timing) {
	if (intent.trim().length === 0) throw new ControlPlaneError(`/${workflowKind} requires human intent`);
	ensureWorkflowCompatibility(active, workflowKind, intent);
	if (active && active.status === "unresolved" && sameIntent(active, intent)) {
		const reusableTiming = active.workflowKind === workflowKind && active.timing?.status === "active" ? active.timing : timing;
		const reused = { ...active, workflowKind, timing: reusableTiming, mutationPolicy: MUTATION_POLICIES[workflowKind.toUpperCase()] ?? MUTATION_POLICIES.WORK, retryDecision: "reused" };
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
	const inventory = parseJson(result, "Sextant architectural orientation");
	const directMatches = selectDirectConcepts(state.intent, inventory);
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
	const projection = buildOrientationProjection(state.intent, direct, related);
	const next = {
		...state,
		orientationState: "succeeded",
		orientationIntentFingerprint: state.intentFingerprint,
		sextantConfig: config,
		orientationInventory: inventory,
		directConceptIds: direct.map((concept) => concept.id),
		conceptMatchReasons: Object.fromEntries(direct.map((concept) => [concept.id, { ...concept.match, score: concept.score }])),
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

export async function transitionToGovernedTurn(prompt, state, transitioner, onState, onEvidence) {
	const governedPrompt = composeGovernedPrompt(state.orientationProjection, prompt);
	const transitionAt = new Date().toISOString();
	await transitioner.sendUserMessage(governedPrompt, { deliverAs: "followUp", expandPromptTemplates: false });
	const next = { ...state, status: "completed", transitionState: "succeeded", transitionAt, governedMessageComposed: true, mutationPolicy: state.workflowKind === "implement" ? MUTATION_POLICIES.IMPLEMENT : state.mutationPolicy };
	onState(next);
	onEvidence({ commandKind: state.workflowKind, workItemId: state.workItemId, promptId: state.promptId, transition: { status: "succeeded", timestamp: transitionAt, orientationFirst: true, orientationBytes: Buffer.byteLength(state.orientationProjection), assembledPromptBytes: Buffer.byteLength(prompt) }, governedMessageComposed: true, mutationPolicy: next.mutationPolicy });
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
