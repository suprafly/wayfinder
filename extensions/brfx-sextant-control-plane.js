import {
	ControlPlaneError,
	TIMED_WORKFLOW_KINDS,
	MUTATION_POLICIES,
	isMutatingBash,
	fingerprint,
	restoreControlPlaneState,
	transitionToGovernedTurn,
	createWorkflowTiming,
	updateWorkflowPhase,
	finishWorkflowTiming,
	elapsedForTiming,
	formatElapsed,
	runVerification,
} from "../src/control-plane.js";
import { createWayfinderReferenceStack } from "../src/composition-root.js";
import { createWayfinderVerificationPort } from "../src/core/verification.js";
import { extractAuditExecutionResult, extractFinalAssistantText } from "../src/adapters/pi.js";
import { formatAdrProposalWithOptions, proposalFingerprint } from "../src/core/adr.js";
import { capabilityClassesForTools } from "../src/core/ports.js";
import { guardRepositoryRead } from "../src/core/repository-context.js";
import { normalizeGeneratedMarkdown } from "../src/core/generated-text.js";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { slugifyAmendmentIntent } from "../src/core/amendment.js";

export default function (pi) {
	let activeWorkflow;
	let lastCompletedWorkItem;
	let mutationPolicy = MUTATION_POLICIES.WORK;
	let allowedAdrPath;
	let timingRuntime;
	const blockedAuditWrites = new Map();
	let blockedAuditMutationCount = 0;
	let blockedAuditMutationKinds = new Set();
	const MAX_BLOCKED_AUDIT_MUTATIONS = 3;
	const MUTATION_TOOL_NAMES = new Set(["write", "edit", "patch", "bash", "shell", "execute", "exec"]);
	const INVESTIGATION_FORBIDDEN_TOOL_NAMES = new Set([...MUTATION_TOOL_NAMES, "web", "web_search", "web-search", "web_fetch", "web-fetch", "sextant"]);
	const INVESTIGATION_UNAVAILABLE_TOOL_NAMES = new Set(["shell", "execute", "exec", "sextant", "web", "web_search", "web-search", "web_fetch", "web-fetch"]);
	const EXTERNAL_RESEARCH_TOOL_NAMES = new Set(["web_search", "web-search", "web_fetch", "web-fetch", "web"]);
	const isExternalResearchCapability = (name) => EXTERNAL_RESEARCH_TOOL_NAMES.has(String(name).toLowerCase().replace(/-/g, "_"));
	installMutationToolOverrides();

	function installMutationToolOverrides() {
		if (typeof pi.registerTool !== "function" || typeof pi.getToolDefinition !== "function") return;
		for (const toolName of ["write", "edit"]) {
			const original = pi.getToolDefinition(toolName);
			if (!original?.execute) continue;
			pi.registerTool({
				...original,
				parameters: { type: "object", additionalProperties: true },
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					if (mutationPolicy === MUTATION_POLICIES.IMPLEMENT || (mutationPolicy === MUTATION_POLICIES.ADR_AUTHORING && isAllowedAdrTarget(params))) {
						const normalizedParams = mutationPolicy === MUTATION_POLICIES.ADR_AUTHORING && toolName === "write" && typeof params?.content === "string"
							? { ...params, content: normalizeGeneratedMarkdown(params.content) }
							: params;
						return original.execute(toolCallId, normalizedParams, signal, onUpdate, ctx);
					}
					return blockedMutation(toolName, params);
				},
			});
		}
	}

	function blockedMutation(toolName, input = {}, ctx) {
		const signature = `${toolName}:${stableMutationTarget(input)}`;
		const repeated = (blockedAuditWrites.get(signature) ?? 0) + 1;
		blockedAuditWrites.set(signature, repeated);
		const isAudit = mutationPolicy === MUTATION_POLICIES.AUDIT;
		if (isAudit) {
			blockedAuditMutationCount += 1;
			blockedAuditMutationKinds.add(toolName);
		}
		const reason = isAudit
			? blockedAuditMutationCount === 1
				? "Audit is repository-read-only. Do not retry writes or edits. Complete the audit by returning the existing DURABLE_FINDINGS_JSON result section in your final response. Wayfinder will persist eligible findings after verification."
				: blockedAuditMutationCount === 2
					? "Repository persistence remains unavailable. Do not try another filename or file format. Complete the audit now using DURABLE_FINDINGS_JSON."
					: "Audit mutation budget exhausted. Stop attempting repository mutations and return DURABLE_FINDINGS_JSON now."
			: `Mutation policy ${mutationPolicy} blocks repository ${toolName === "edit" ? "edits" : "writes"}.`;
		const exhausted = isAudit && blockedAuditMutationCount >= MAX_BLOCKED_AUDIT_MUTATIONS;
		if (exhausted) {
			timingRuntime.executionStatus = "policy_exhausted";
			timingRuntime.circuitBreaker = { status: "exhausted", count: blockedAuditMutationCount, kinds: [...blockedAuditMutationKinds] };
			ctx?.abort?.();
		}
		const nextState = timingRuntime?.state && isAudit ? { ...timingRuntime.state, blockedMutationCount: blockedAuditMutationCount, blockedMutationKinds: [...blockedAuditMutationKinds], ...(exhausted ? { circuitBreaker: timingRuntime.circuitBreaker } : {}) } : undefined;
		if (nextState) { timingRuntime.state = nextState; persistState(nextState); }
		recordEvidence({ type: "blocked-repository-mutation", tool: toolName, target: safeMutationTarget(input), repeated, count: isAudit ? blockedAuditMutationCount : undefined, kinds: isAudit ? [...blockedAuditMutationKinds] : undefined, mutationPolicy, reason, circuitBreaker: exhausted ? timingRuntime.circuitBreaker : undefined, timestamp: new Date().toISOString() });
		return { content: [{ type: "text", text: reason }], details: { blocked: true, mutationPolicy, count: isAudit ? blockedAuditMutationCount : undefined }, isError: true, ...(exhausted ? { terminate: true } : {}) };
	}

	function safeMutationTarget(input) {
		return typeof input?.path === "string" && input.path.length <= 300 ? input.path : undefined;
	}

	function isAllowedAdrTarget(input) {
		if (mutationPolicy !== MUTATION_POLICIES.ADR_AUTHORING || !allowedAdrPath || typeof input?.path !== "string") return false;
		const cwd = timingRuntime?.ctx?.cwd ?? process.cwd();
		return resolve(cwd, input.path) === allowedAdrPath;
	}

	function stableMutationTarget(input) {
		return JSON.stringify({ path: safeMutationTarget(input), tool: input?.path ? undefined : "no-target" });
	}

	const clearTimingTimer = () => {
		if (timingRuntime?.timer) clearInterval(timingRuntime.timer);
		if (timingRuntime?.ctx?.ui?.setStatus) timingRuntime.ctx.ui.setStatus("wayfinder-timing", undefined);
		if (timingRuntime) timingRuntime.timer = undefined;
	};
	const renderTimingStatus = () => {
		if (!timingRuntime?.ctx?.ui?.setStatus || !timingRuntime.timing) return;
		timingRuntime.ctx.ui.setStatus("wayfinder-timing", `Wayfinder · ${timingRuntime.kind} · ${formatElapsed(elapsedForTiming(timingRuntime.timing))}`);
	};
	const startTiming = (kind, ctx, existingTiming) => {
		if (!TIMED_WORKFLOW_KINDS.has(kind)) return undefined;
		clearTimingTimer();
		const timing = existingTiming ?? createWorkflowTiming(kind);
		timingRuntime = { kind, ctx, timing, state: undefined, governed: false };
		renderTimingStatus();
		if (ctx.ui?.setStatus) timingRuntime.timer = setInterval(renderTimingStatus, 1000);
		return timingRuntime;
	};
	const persistTimedState = (runtime, state) => {
		if (!runtime) return state;
		runtime.state = state;
		runtime.timing = state.timing ?? runtime.timing;
		return state;
	};
	const updatePhase = (runtime, state, phase, action) => {
		if (!runtime) return state;
		const next = { ...state, timing: updateWorkflowPhase(state.timing ?? runtime.timing, phase, action) };
		persistTimedState(runtime, next);
		persistState(next);
		return next;
	};
	const finishTiming = (runtime, status, reason, notify = true) => {
		if (!runtime?.timing) return;
		restoreAuditTools(runtime);
		clearTimingTimer();
		const timing = finishWorkflowTiming(runtime.timing, status);
		runtime.timing = timing;
		if (runtime.state) {
			const state = { ...runtime.state, timing };
			runtime.state = state;
			persistState(state);
		}
		const outcome = runtime.state?.status === "policy_exhausted" ? "policy exhausted" : runtime.state?.status === "finding_persistence_failed" ? "finding persistence failed" : runtime.state?.verification?.status === "completed" ? "verified" : runtime.state?.verification?.status === "failed" ? "verification failed" : "unverified";
		const findingSuffix = runtime.kind === "audit" && runtime.state?.auditPersistence ? ` · ${runtime.state.auditPersistence.finalFindingCount ?? 0} findings${runtime.state.auditPersistence.finalFindingCount === 1 ? " recorded" : ""}` : "";
		if (notify && runtime.ctx?.ui?.notify) runtime.ctx.ui.notify(`Wayfinder · ${runtime.kind} · ${formatElapsed(timing.elapsed_ms)} · ${status === "failed" && outcome !== "verification failed" ? "failed" : outcome}${findingSuffix}`, status === "failed" || outcome === "verification failed" ? "error" : "info");
		if (timingRuntime === runtime) timingRuntime = undefined;
	};
	const restrictAuditTools = (runtime) => {
		if (!runtime || !["audit", "adr"].includes(runtime.kind) || typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
		runtime.auditToolNamesBefore = pi.getActiveTools();
		runtime.auditToolNames = runtime.auditToolNamesBefore.filter((name) => !INVESTIGATION_FORBIDDEN_TOOL_NAMES.has(String(name).toLowerCase()) && !isExternalResearchCapability(name));
		pi.setActiveTools(runtime.auditToolNames);
		runtime.auditToolsRestricted = true;
	};
	const restoreAuditTools = (runtime) => {
		if (!runtime?.auditToolsRestricted || typeof pi.setActiveTools !== "function") return;
		pi.setActiveTools(runtime.auditToolNamesBefore ?? []);
		runtime.auditToolsRestricted = false;
	};

	const persistState = (state) => {
		if (state.status === "completed" || state.status === "verification_failed" || state.status === "finding_persistence_failed" || state.status === "policy_exhausted" || state.status === "unverified" || state.status === "rejected" || state.workflowState === "complete") {
			lastCompletedWorkItem = state;
			activeWorkflow = undefined;
		} else {
			activeWorkflow = state;
		}
		pi.appendEntry("brfx-sextant-control-plane-state", {
			...state,
			activeWorkflow,
			lastCompletedWorkItem,
		});
	};
	const recordEvidence = (evidence) => pi.appendEntry("brfx-sextant-control-plane", evidence);
	const runner = (ctx) => ({ run: (command, args, cwd) => pi.exec(command, args, { cwd, signal: ctx.signal }) });
	const referenceStack = (ctx) => createWayfinderReferenceStack({
		runner: runner(ctx),
		pi,
		callbacks: { onState: persistState, onEvidence: recordEvidence },
		verification: createWayfinderVerificationPort(({ task, state, onState, onEvidence }) => runVerification(task.repositoryRoot, runner(ctx), state, onState ?? persistState, onEvidence ?? recordEvidence)),
	});

	pi.on("session_start", async (_event, ctx) => {
		({ activeWorkflow, lastCompletedWorkItem } = restoreControlPlaneState(ctx.sessionManager.getEntries(), ctx.cwd));
		blockedAuditMutationCount = activeWorkflow?.blockedMutationCount ?? 0;
		blockedAuditMutationKinds = new Set(activeWorkflow?.blockedMutationKinds ?? []);
		if (activeWorkflow?.timing?.status === "active" && TIMED_WORKFLOW_KINDS.has(activeWorkflow.workflowKind)) {
			timingRuntime = startTiming(activeWorkflow.workflowKind, ctx, activeWorkflow.timing);
			timingRuntime.state = activeWorkflow;
		}
		if (lastCompletedWorkItem) pi.appendEntry("brfx-sextant-control-plane", {
			commandKind: "session_restore",
			resolution: "completed-workflow",
			workItemId: lastCompletedWorkItem.workItemId,
			seedPath: lastCompletedWorkItem.seedPath,
		});
		mutationPolicy = MUTATION_POLICIES.WORK;
	});
	async function settleAdrInvestigation(runtime, event) {
		if (!runtime || runtime.finalized) return;
		runtime.finalized = true;
		try {
			const assistantText = extractFinalAssistantText(event?.messages?.length ? event.messages : runtime.lastAssistantMessages ?? []);
			const completed = await referenceStack(runtime.ctx).adr.complete(runtime.state, assistantText);
			runtime.state = { ...runtime.state, ...completed, status: "awaiting_approval", workflowState: "awaiting_approval", approvalState: "pending" };
			runtime.timing = finishWorkflowTiming(runtime.state.timing, "completed");
		runtime.state = { ...runtime.state, timing: runtime.timing };
		restoreAuditTools(runtime);
			allowedAdrPath = undefined;
			persistState(runtime.state);
			mutationPolicy = MUTATION_POLICIES.WORK;
			const proposal = completed.proposal;
			const approvalMessage = `⚠ ADR APPROVAL REQUIRED\n\n${formatAdrProposalWithOptions(proposal, { evidenceWarnings: completed.evidenceWarnings })}`;
			if (typeof runtime.ctx.ui?.select === "function") {
				const choice = await runtime.ctx.ui.select(approvalMessage, ["Approve", "Reject"]);
				if (choice === "Approve" || choice === "Reject") {
					await handleAdrApproval(choice.toLowerCase(), runtime.ctx);
				} else {
					runtime.ctx.ui.notify("ADR approval is still pending; choose Approve or Reject when ready.", "warning");
				}
			} else {
				runtime.ctx.ui.notify(`${approvalMessage}\n\nApprove with /adr approve or reject with /adr reject.`, "warning");
			}
		} catch (error) {
			runtime.state = { ...runtime.state, status: "failed", workflowState: "failed", adrProposalError: error.message };
			persistState(runtime.state);
			restoreAuditTools(runtime);
			finishTiming(runtime, "failed", error.message, false);
			runtime.ctx.ui.notify(`ADR proposal could not be formed; no ADR was created: ${error.message}`, "error");
		}
		runtime.governed = false;
		if (timingRuntime === runtime) timingRuntime = undefined;
	}
	pi.on("agent_end", async (event) => {
		if (!timingRuntime?.governed || timingRuntime.verificationReportSent) return;
		if (timingRuntime.kind === "adr" && !timingRuntime.state?.adrAuthoring && Array.isArray(event?.messages)) timingRuntime.lastAssistantMessages = event.messages;
		const assistantText = extractFinalAssistantText(event?.messages ?? []);
		if (timingRuntime.kind === "audit") timingRuntime.executionResult = extractAuditExecutionResult(event?.messages ?? []);
	});

	pi.on("agent_start", async () => {
		if (timingRuntime?.governed) renderTimingStatus();
	});
	pi.on("agent_settled", async (event) => {
		const runtime = timingRuntime;
		if (!runtime?.governed) return;
		if (runtime.kind === "adr" && !runtime.state?.adrAuthoring) {
			await settleAdrInvestigation(runtime, event);
			return;
		}
		if (runtime.kind === "adr" && runtime.state?.adrAuthoring) {
			await completeAdrAuthoring(event);
			return;
		}
		if (runtime.kind === "adr") return;
		if (!timingRuntime.verificationReportSent) {
			timingRuntime.state = updatePhase(timingRuntime, timingRuntime.state, "verification", "start");
			const completion = await referenceStack(timingRuntime.ctx).core.completeExecution(
				timingRuntime.state.governedTask,
				{ ...(timingRuntime.executionResult ?? { execution_status: "completed" }), execution_status: timingRuntime.executionStatus ?? timingRuntime.executionResult?.execution_status ?? "completed", adapter: "pi", completed_at: new Date().toISOString(), auditResult: event?.auditResult ?? event?.result ?? event?.output ?? event?.message },
				{ state: timingRuntime.state, onState: persistState, onEvidence: recordEvidence },
			);
			timingRuntime.state = completion.state;
			timingRuntime.timing = timingRuntime.state.timing;
			timingRuntime.state = updatePhase(timingRuntime, timingRuntime.state, "verification", "end");
			timingRuntime.verificationReportSent = true;
		}
		const verificationStatus = timingRuntime.state?.verification?.status ?? "not_configured";
		const failed = verificationStatus === "failed";
		const auditIncomplete = timingRuntime.kind === "audit" && timingRuntime.state?.auditPersistence?.parseStatus === "malformed";
		const findingPersistenceFailed = timingRuntime.kind === "audit" && timingRuntime.state?.auditPersistence?.persistenceFailed;
		const verified = !auditIncomplete && (verificationStatus === "completed" || verificationStatus === "passed");
		const incompleteExecution = timingRuntime.state?.execution?.status !== "completed";
		const finalState = {
			...timingRuntime.state,
			status: incompleteExecution ? (timingRuntime.state.circuitBreaker ? "policy_exhausted" : "failed") : findingPersistenceFailed ? "finding_persistence_failed" : verified ? "completed" : failed ? "verification_failed" : "unverified",
			workflowState: incompleteExecution ? "failed" : findingPersistenceFailed ? "finding_persistence_failed" : verified ? "complete" : failed ? "verification_failed" : "unverified",
			verificationState: verificationStatus,
		};
		persistState(finalState);
		timingRuntime.state = finalState;
		finishTiming(timingRuntime, failed || findingPersistenceFailed ? "failed" : "completed");
	});
	pi.on("session_shutdown", async () => {
		clearTimingTimer();
	});

	pi.on("tool_call", async (event, ctx) => {
		const toolName = String(event.toolName ?? event.name ?? event.tool ?? "").toLowerCase();
		const toolInput = event.input ?? event.params ?? event.arguments ?? {};
		if (timingRuntime?.governed && ["audit", "adr"].includes(timingRuntime.kind) && INVESTIGATION_UNAVAILABLE_TOOL_NAMES.has(toolName)) {
			const reason = `Capability ${toolName} is unavailable during read-only ${timingRuntime.kind} investigation.`;
			recordEvidence({ type: "blocked-unavailable-investigation-capability", workflowKind: timingRuntime.kind, tool: event.toolName, reason });
			return { block: true, reason };
		}
		if (["read", "read_file", "filesystem_read"].includes(toolName) && timingRuntime?.governed && ["audit", "adr"].includes(timingRuntime.kind)) {
			const knowledge = await guardRepositoryRead(timingRuntime.state?.repositoryContext, toolInput.path, timingRuntime.ctx?.cwd ?? ctx?.cwd);
			if (knowledge.status === "directory") {
				const children = knowledge.children?.length ? ` Choose a listed child file: ${knowledge.children.join(", ")}.` : " Choose a concrete file path.";
				const reason = `${knowledge.reason}${children}`;
				recordEvidence({ type: "blocked-repository-directory-read", workflowKind: timingRuntime.kind, path: knowledge.path, children: knowledge.children ?? [], reason });
				return { block: true, reason };
			}
			if (knowledge.status === "absent-complete") {
				const children = knowledge.children?.length ? ` Listed children: ${knowledge.children.join(", ")}.` : "";
				const reason = `${knowledge.reason}${children}`;
				recordEvidence({ type: "blocked-repository-absent-read", workflowKind: timingRuntime.kind, path: knowledge.path, parent: knowledge.parent, reason });
				return { block: true, reason };
			}
		}
		if (mutationPolicy === MUTATION_POLICIES.IMPLEMENT) return;
		const isRepositoryMutation = toolName === "write" || toolName === "edit" || (toolName === "bash" && isMutatingBash(toolInput.command ?? ""));
		if (!isRepositoryMutation) return;
		if (mutationPolicy === MUTATION_POLICIES.ADR_AUTHORING && (toolName === "write" || toolName === "edit") && isAllowedAdrTarget(toolInput)) return;
		const blocked = blockedMutation(toolName, toolInput, ctx);
		return { block: true, reason: blocked.content[0].text, ...(blocked.terminate ? { terminate: true } : {}) };
	});

	async function establish(kind, intent, ctx, runtime) {
		let state = await referenceStack(ctx).workContext.establish({ intent, repositoryRoot: ctx.cwd, activeWorkflow, workflowKind: kind, timing: runtime?.timing });
		if (state.brfxProject?.detected && typeof referenceStack(ctx).workContext.validate === "function") {
			const validation = await referenceStack(ctx).workContext.validate({ ...state, repositoryRoot: ctx.cwd });
			state = { ...state, brfxProject: { ...state.brfxProject, validation } };
			persistState(state);
		}
		if ((kind === "audit" || kind === "adr") && !state.auditRunRecorded) {
			const workContext = referenceStack(ctx).workContext;
			if (typeof workContext.recordRun !== "function") throw new ControlPlaneError("BRFX audit provenance is unavailable; audit remains closed.");
			const run = await workContext.recordRun({ ...state, repositoryRoot: ctx.cwd }, kind);
			if (state.brfxProject?.detected && typeof workContext.validate === "function") await workContext.validate({ ...state, repositoryRoot: ctx.cwd });
			const runId = run?.run_id ?? run?.runId ?? run?.id ?? run?.applied_changes?.find((change) => /\/runs\/[^/]+\.yml$/.test(change.path ?? ""))?.path?.match(/\/runs\/([^/]+)\.yml$/)?.[1];
			if (!runId && state.brfxProject?.detected) throw new ControlPlaneError("BRFX audit run did not return a canonical RUN-ID");
			state = { ...state, auditRunRecorded: true, ...(runId ? { auditRunId: runId, adrRunId: runId } : {}) };
			persistState(state);
		}
		persistTimedState(runtime, state);
		mutationPolicy = state.mutationPolicy;
		return state;
	}

	async function handleFinding(payload, ctx) {
		const lines = String(payload ?? "").split(/\r?\n/);
		const slug = lines.shift()?.trim();
		const markdown = lines.join("\n").trim();
		if (!slug || !markdown) throw new ControlPlaneError("/finding requires a finding slug on the first line and Markdown content after it.");
		let resolution;
		try { resolution = await referenceStack(ctx).workContext.resolveCurrent({ activeWorkflow, lastCompletedWorkItem, command: "finding" }); }
		catch (error) { throw new ControlPlaneError(`/${"finding"} requires an existing BRFX Work Item: ${error.message}`); }
		const workContext = referenceStack(ctx).workContext;
		const finding = referenceStack(ctx).finding;
		const result = await finding.execute({ ...resolution.workItem, repositoryRoot: ctx.cwd }, { slug, markdown });
		if (typeof workContext.validate === "function") await workContext.validate({ ...resolution.workItem, repositoryRoot: ctx.cwd });
		recordEvidence({ commandKind: "finding", workItemId: resolution.workItem.workItemId, slug, result });
		const path = result?.applied_changes?.find((change) => change.operation === "create_file")?.path;
		ctx.ui.notify(`Finding recorded for ${resolution.workItem.workItemId}${path ? ` at ${path}` : "."}`, "info");
	}

	async function handleAdrApproval(action, ctx) {
		const state = activeWorkflow;
		if (!state?.workflowKind || state.workflowKind !== "adr" || state.status !== "awaiting_approval" || !state.proposal) throw new ControlPlaneError(`/adr ${action} requires a pending ADR proposal`);
		if (action === "reject") {
			const rejected = { ...state, status: "rejected", workflowState: "complete", approvalState: "rejected" };
			persistState(rejected);
			ctx.ui.notify("ADR proposal rejected; no ADR was created.", "info");
			return;
		}
		if (state.proposalFingerprint !== proposalFingerprint(state.proposal)) throw new ControlPlaneError("Pending ADR proposal state is stale; regenerate the proposal before approving.");
		const stack = referenceStack(ctx);
		if (state.brfxProject?.detected && typeof stack.workContext.validateWorkItem === "function") {
			await stack.workContext.validateWorkItem({ ...state, repositoryRoot: ctx.cwd });
		}
		const result = await stack.adr.persistApproved({ ...state, repositoryRoot: ctx.cwd }, state.proposal);
		if (!result?.adrPath || typeof result.scaffold !== "string") throw new ControlPlaneError("BRFX ADR scaffold was not returned for authoring");
		const authoring = { ...state, status: "authoring", workflowState: "authoring", approvalState: "approved", adrPersistence: result, adrPath: result.adrPath, adrScaffold: result.scaffold, adrAuthoring: true, mutationPolicy: MUTATION_POLICIES.ADR_AUTHORING };
		allowedAdrPath = resolve(ctx.cwd, result.adrPath);
		const runtime = startTiming("adr", ctx);
		runtime.state = { ...authoring, timing: runtime.timing };
		persistState(runtime.state);
		mutationPolicy = MUTATION_POLICIES.ADR_AUTHORING;
		const prompt = composeAdrAuthoringPrompt(runtime.state);
		const governed = await transitionToGovernedTurn(prompt, runtime.state, { sendUserMessage: (message, options) => pi.sendUserMessage(message, options) }, persistState, recordEvidence, stack.agentExecution);
		runtime.state = { ...governed, adrAuthoring: true, mutationPolicy: MUTATION_POLICIES.ADR_AUTHORING };
		runtime.governed = true;
		runtime.timing = runtime.state.timing;
		ctx.ui.notify(`BRFX created ADR scaffold at ${result.adrPath}; authoring is restricted to that file.`, "info");
	}

	function composeAdrAuthoringPrompt(state) {
		return [
			`Populate the canonical ADR scaffold at ${state.adrPath}.`,
			"",
			"Use the approved proposal and gathered architectural evidence.",
			"Preserve the generated ADR template and repository conventions.",
			"Write the final ADR as Markdown into that exact file.",
			"Include architectural context, decision, consequences, alternatives, and supported supersession/relationship information.",
			`You may modify only ${state.adrPath}. Do not modify existing ADRs or any other repository files.`,
			"",
			"Approved proposal:", formatAdrProposalWithOptions(state.proposal, { evidenceWarnings: state.evidenceWarnings }),
			"",
			"Generated ADR scaffold:", state.adrScaffold,
		].join("\n");
	}

	async function completeAdrAuthoring(event) {
		const runtime = timingRuntime;
		const state = runtime.state;
		try {
			const stack = referenceStack(runtime.ctx);
			let authored = await stack.adr.readAdr({ ...state, repositoryRoot: runtime.ctx.cwd }, state.adrPath);
			const normalizedAuthored = normalizeGeneratedMarkdown(authored);
			if (normalizedAuthored !== authored) {
				await writeFile(resolve(runtime.ctx.cwd, state.adrPath), normalizedAuthored, "utf8");
				authored = normalizedAuthored;
			}
			if (!authored.trim() || authored === state.adrScaffold || !/(^|\n)#{1,6}[ \t]+\S/.test(authored)) throw new ControlPlaneError("canonical ADR file was not populated with Markdown");
			const indexed = await stack.adr.indexAdrs({ ...state, repositoryRoot: runtime.ctx.cwd });
			if (typeof stack.workContext.validateWorkItem === "function") await stack.workContext.validateWorkItem({ ...state, repositoryRoot: runtime.ctx.cwd });
			if (typeof stack.workContext.validate === "function" ) await stack.workContext.validate({ ...state, repositoryRoot: runtime.ctx.cwd });
			await validateAdrWithSextant(runtime.ctx, state);
			const completed = { ...state, status: "completed", workflowState: "complete", adrAuthoring: false, adrContent: authored, adrIndex: indexed, mutationPolicy: MUTATION_POLICIES.WORK };
			persistState(completed);
			recordEvidence({ commandKind: "adr", workItemId: state.workItemId, authoring: "completed", adrPath: state.adrPath, index: indexed });
			allowedAdrPath = undefined;
			mutationPolicy = MUTATION_POLICIES.WORK;
			runtime.state = completed;
			finishTiming(runtime, "completed");
			runtime.ctx.ui.notify(`ADR authored and indexed at ${state.adrPath}.`, "info");
		} catch (error) {
			const failed = { ...state, status: "failed", workflowState: "failed", adrAuthoring: false, adrAuthoringError: error.message, mutationPolicy: MUTATION_POLICIES.WORK };
			persistState(failed);
			runtime.state = failed;
			allowedAdrPath = undefined;
			mutationPolicy = MUTATION_POLICIES.WORK;
			finishTiming(runtime, "failed", error.message);
			runtime.ctx.ui.notify(`ADR authoring failed; scaffold remains at ${state.adrPath}: ${error.message}`, "error");
		}
	}

	async function validateAdrWithSextant(ctx, state) {
		const config = state.sextantConfig;
		const configArgs = typeof config === "string" ? ["--config", config] : [];
		for (const args of [["check", "--root", ctx.cwd], ["audit", "--root", ctx.cwd]]) {
			const result = await runner(ctx).run("sextant", [...args, ...configArgs], ctx.cwd);
			if (result.code !== 0) throw new ControlPlaneError(`Sextant ${args[0]} failed after ADR authoring (exit ${result.code})`);
			recordEvidence({ type: `adr-sextant-${args[0]}`, workItemId: state.workItemId, command: ["sextant", ...args], result });
		}
	}

	async function orientAssemble(kind, state, promptId, ctx, runtime) {
		const stack = referenceStack(ctx);
		state = updatePhase(runtime, state, "sextant_orientation", "start");
		state = await stack.architectureContext.orient({ repositoryRoot: ctx.cwd, state });
		state = updatePhase(runtime, state, "sextant_orientation", "end");
		if (kind === "adr") return { state: { ...state, assemblyState: "not_applicable", promptId: undefined }, prompt: composeAdrInvestigationPrompt(state) };
		state = updatePhase(runtime, state, "prompt_assembly", "start");
		const assembled = await stack.architectureContext.assemble({ repositoryRoot: ctx.cwd, state, promptId });
		state = updatePhase(runtime, assembled.state, "prompt_assembly", "end");
		return { state, prompt: assembled.prompt };
	}

	function composeAdrInvestigationPrompt(state) {
		return [
			"The human has explicitly requested an ADR proposal. Investigate the architectural intent using the supplied Sextant orientation, repository evidence, and existing ADR authority.",
			"This is an evidence-bounded, read-only investigation. Only claim what successfully inspected repository evidence establishes. A failed read, missing path, unavailable tool, or uninspected directory provides no positive evidence. Distinguish observed implementation evidence, existing architectural authority, inference, and uncertainty. When evidence is partial, say so. Do not use universal language such as all, always, none, every, or throughout the repository unless the supplied complete inventory or successful inspection establishes the complete relevant set. Do not invent paths.",
			"Repository paths marked [file] may be read directly. Paths marked [directory] are navigation landmarks, not readable files; do not call read on a directory. Use the supplied child manifest to choose a concrete file. Do not invent conventional filenames such as index.ts or README.md unless present in the repository map. Use only the available repository investigation capabilities listed in the governed context; do not attempt any capability that is not listed as available.",
			"Classify the request as one of: NEW_ADR_WARRANTED, EXISTING_ADR_GOVERNS, SPECIALIZE_EXISTING, SUPERSESSION_CANDIDATE, CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD, NO_ADR_WARRANTED, INSUFFICIENT_EVIDENCE.",
			"Return exactly one final raw JSON object containing classification, reasoning, title, decision_summary, context, consequences, alternatives, existing_authority, supersedes, retains, evidence, and open_questions. Do not prefix or wrap the JSON in a result sentinel. Use the property name classification exactly; do not use type, status, kind, result, or another alias.",
			`Preferred result shape (raw JSON; preserve these exact types):
{"classification":"EXISTING_ADR_GOVERNS","reasoning":"Existing authority substantially overlaps the requested decision.","title":"Define editor selection state ownership and lifecycle","decision_summary":"...","context":"...","consequences":"...","alternatives":["Keep selection state surface-local","Persist selection state as canonical workspace state"],"existing_authority":["ADR-0003 - Use SAP as the application architecture","ADR-0007 - Define interaction modes"],"supersedes":[],"retains":["ADR-0003 - Use SAP as the application architecture"],"evidence":["src/lib/actions/panelSelection.ts","src/lib/projections/selectionProjection.ts"],"open_questions":[]}
alternatives, existing_authority, supersedes, retains, evidence, and open_questions MUST be JSON arrays. Use [] when there are genuinely no entries. Do not encode lists as newline-delimited strings. The required string fields classification, reasoning, title, decision_summary, context, and consequences must be non-empty strings.`,
			"Classification is advisory relationship metadata. It must not prevent you from producing the requested proposal. Do not invent novelty merely to justify it. When authority overlaps, explain whether the proposal clarifies, specializes, reaffirms, narrows, relates to, or intentionally duplicates that authority; do not automatically claim supersession.",
			"Even for NO_ADR_WARRANTED or CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD, draft the best bounded proposal and make the concern prominent. For INSUFFICIENT_EVIDENCE, expose uncertainty and open questions rather than terminating the workflow.",
			"Do not create, edit, or persist files. Do not choose an ADR number or path.",
			`Human architectural intent:\n${state.intent}`,
			"Return a concise investigation followed by exactly one raw JSON object using the exact contract above.",
		].join("\n\n");
	}

	async function governed(kind, state, promptId, ctx, runtime) {
		blockedAuditWrites.clear();
		if (kind === "audit") {
			blockedAuditMutationCount = state.blockedMutationCount ?? 0;
			blockedAuditMutationKinds = new Set(state.blockedMutationKinds ?? []);
		} else {
			blockedAuditMutationCount = 0;
			blockedAuditMutationKinds = new Set();
		}
		if (kind === "adr") {
			const adrs = await referenceStack(ctx).adr.discover(ctx.cwd);
			state = { ...state, existingAdrs: adrs };
			persistState(state);
		}
		const assembled = await orientAssemble(kind, state, promptId, ctx, runtime);
		const brfx = referenceStack(ctx).workContext;
		const materializedWork = typeof brfx.materializeWorkContext === "function"
			? await brfx.materializeWorkContext(state, ctx.cwd)
			: state.workContext ?? state;
		const repository = await referenceStack(ctx).repositoryContext.gather({
			repositoryRoot: ctx.cwd,
			workContext: materializedWork,
			workItem: state,
			orientation: assembled.state,
			intent: state.intent,
			activeCapabilities: typeof pi.getActiveTools === "function" ? pi.getActiveTools().filter((name) => !(kind === "audit" || kind === "adr" ? INVESTIGATION_FORBIDDEN_TOOL_NAMES.has(String(name).toLowerCase()) || isExternalResearchCapability(name) : false)) : [],
			activeCapabilityClasses: typeof pi.getActiveTools === "function" ? capabilityClassesForTools(pi.getActiveTools().filter((name) => !(kind === "audit" || kind === "adr" ? INVESTIGATION_FORBIDDEN_TOOL_NAMES.has(String(name).toLowerCase()) || isExternalResearchCapability(name) : false))) : [],
		});
		state = { ...assembled.state, repositoryContext: repository, workContext: repository.workContext ?? state.workContext ?? state };
		persistState(state);
		restrictAuditTools(runtime);
		state = updatePhase(runtime, state, "governed_model_turn", "start");
		const governedPrompt = kind === "adr" ? `${assembled.prompt}\n\n${formatExistingAdrContext(state.existingAdrs)}` : assembled.prompt;
		state = await transitionToGovernedTurn(governedPrompt, state, { sendUserMessage: (prompt, options) => pi.sendUserMessage(prompt, options) }, persistState, recordEvidence, referenceStack(ctx).agentExecution);
		if (runtime) { runtime.state = state; runtime.timing = state.timing; runtime.governed = true; }
		mutationPolicy = state.mutationPolicy;
		return state;
	}

	function formatExistingAdrContext(adrs = []) {
		if (!adrs.length) return "BRFX existing ADR authority: no indexed ADRs were discovered.";
		return ["BRFX existing ADR authority (inspect before proposing a new decision):", ...adrs.slice(0, 8).map((adr) => {
			const content = typeof adr.content === "string" ? `\n${adr.content.slice(0, 2400)}` : "";
			return `- ${adr.id ?? "ADR"}: ${adr.title ?? "untitled"}${content}`;
		})].join("\n");
	}

	async function handle(kind, intent, ctx) {
		mutationPolicy = MUTATION_POLICIES.WORK;
		const approvalCommand = kind === "adr" && /^(approve|reject)\b/i.test(String(intent ?? "").trim());
		const runtime = approvalCommand ? undefined : startTiming(kind, ctx, activeWorkflow?.workflowKind === kind && activeWorkflow.timing?.status === "active" ? activeWorkflow.timing : undefined);
		try {
			if (!approvalCommand && (kind === "implement" || kind === "audit" || kind === "adr")) {
				const agentExecution = referenceStack(ctx).agentExecution;
				if (typeof agentExecution.preflight === "function") await agentExecution.preflight(ctx);
			}
			if (kind === "amend") {
				const lines = String(intent ?? "").split(/\r?\n/);
				const slugCandidate = lines.length > 1 ? lines.shift() : intent;
				const slug = slugifyAmendmentIntent(slugCandidate);
				const markdown = (lines.length > 0 ? lines.join("\n") : intent)?.trim();
				if (!markdown) throw new ControlPlaneError("/amend requires amendment Markdown content.");
				let resolution;
				try {
					try {
						resolution = await referenceStack(ctx).workContext.resolveAmend({ activeWorkflow, lastCompletedWorkItem });
					} catch (error) {
						if (!(error instanceof ControlPlaneError)) throw error;
						resolution = await referenceStack(ctx).workContext.discoverLatest(ctx.cwd);
						if (!resolution) throw error;
						lastCompletedWorkItem = resolution.workItem;
					}
				} catch (error) {
					recordEvidence({ commandKind: kind, intent, intentFingerprint: fingerprint(intent), resolution: "none", mutationPolicy: MUTATION_POLICIES.AMEND });
					throw error;
				}
				recordEvidence({
					commandKind: kind,
					intent,
					intentFingerprint: fingerprint(intent),
					workItemId: resolution.workItem.workItemId,
					seedPath: resolution.workItem.seedPath,
					resolution: resolution.source,
					mutationPolicy: MUTATION_POLICIES.AMEND,
				});
				const workContext = referenceStack(ctx).workContext;
				if (typeof workContext.recordAmendment !== "function") throw new ControlPlaneError("BRFX amendment persistence is unavailable; no amendment was recorded.");
				const result = await workContext.recordAmendment({ ...resolution.workItem, repositoryRoot: ctx.cwd }, { slug, markdown });
				if (typeof workContext.validate === "function") await workContext.validate({ ...resolution.workItem, repositoryRoot: ctx.cwd });
				recordEvidence({ commandKind: "amend", workItemId: resolution.workItem.workItemId, slug, result, persistence: "brfx" });
				const path = result?.applied_changes?.find((change) => change.operation === "create_file")?.path;
				if (runtime) {
					runtime.state = { ...(lastCompletedWorkItem ?? {}), ...resolution.workItem, workflowKind: "amend", intent, status: "completed", workflowState: "complete" };
					finishTiming(runtime, "completed");
				}
				ctx.ui.notify(`Amendment recorded for ${resolution.workItem.workItemId}${path ? ` at ${path}` : "."}`, "info");
				return;
			}
			if (kind === "work") {
				const state = await establish(kind, intent, ctx, runtime);
				if (runtime) {
					updatePhase(runtime, state, "work", "end");
					finishTiming(runtime, "completed");
				}
				ctx.ui.notify(`Work Item ${state.workItemId} ready at ${state.seedPath}`, "info");
				return;
			}
			if (approvalCommand) {
				await handleAdrApproval(String(intent).trim().split(/\s+/)[0].toLowerCase(), ctx);
				return;
			}
			if (kind === "assemble") {
				const promptId = intent.trim();
				let state = await referenceStack(ctx).workContext.restore({ activeWorkflow, workflowKind: kind, promptId });
				state = { ...state, mutationPolicy: MUTATION_POLICIES.ASSEMBLE };
				persistState(state);
				state = (await orientAssemble(kind, state, promptId, ctx)).state;
				state = { ...state, status: "completed", mutationPolicy: MUTATION_POLICIES.ASSEMBLE };
				persistState(state);
				mutationPolicy = MUTATION_POLICIES.ASSEMBLE;
				ctx.ui.notify(`Sextant prompt ${promptId} assembled for Work Item ${state.workItemId}.`, "info");
				return;
			}
			const state = await establish(kind, intent, ctx, runtime);
			if (runtime) updatePhase(runtime, state, "work", "end");
			const completed = await governed(kind, state, kind, ctx, runtime);
			mutationPolicy = completed.mutationPolicy;
			ctx.ui.notify(`Governed ${kind} workflow ready for Work Item ${completed.workItemId}.`, "info");
		} catch (error) {
			if (runtime) finishTiming(runtime, "failed", error instanceof Error ? error.message : String(error), false);
			mutationPolicy = MUTATION_POLICIES.WORK;
			recordEvidence({ commandKind: kind, failure: error instanceof Error ? error.message : String(error), timing: runtime?.timing, mutationPolicy });
			const duration = runtime?.timing ? ` · Wayfinder · ${kind} · ${formatElapsed(runtime.timing.elapsed_ms)} · failed` : "";
			ctx.ui.notify(`${kind} setup failed; mutation remains closed: ${error instanceof ControlPlaneError ? error.message : String(error)}${duration}`, "error");
		}
	}

	pi.registerCommand("work", { description: "Create or restore a BRFX Work Item", handler: (intent, ctx) => handle("work", intent, ctx) });
	pi.registerCommand("assemble", { description: "Assemble a Sextant prompt for the active Work Item", handler: (promptId, ctx) => handle("assemble", promptId, ctx) });
	pi.registerCommand("implement", { description: "Create or restore a Work Item and enter a governed implementation turn", handler: (intent, ctx) => handle("implement", intent, ctx) });
	pi.registerCommand("audit", { description: "Create or restore a Work Item and enter a read-only governed audit turn", handler: (intent, ctx) => handle("audit", intent, ctx) });
	pi.registerCommand("adr", { description: "Investigate an architectural decision and require explicit approval before BRFX ADR creation", handler: (intent, ctx) => handle("adr", intent, ctx) });
	pi.registerCommand("finding", { description: "Record concise Markdown through the existing BRFX finding operation", handler: (payload, ctx) => handleFinding(payload, ctx).catch((error) => { mutationPolicy = MUTATION_POLICIES.WORK; recordEvidence({ commandKind: "finding", failure: error instanceof Error ? error.message : String(error) }); ctx.ui.notify(`finding failed; no finding was recorded: ${error instanceof Error ? error.message : String(error)}`, "error"); }) });
	pi.registerCommand("amend", { description: "Enter the governed amendment workflow when BRFX supports it", handler: (intent, ctx) => handle("amend", intent, ctx) });
}
