import { createGovernedTask } from "./governed-task.js";
import { assertPort, PORT_NAMES } from "./ports.js";
import { verificationWorkflowState } from "./verification.js";
import { eligibleAuditFindings, findingMarkdown, findingPersistenceKey, parseAuditResult } from "./audit-findings.js";
import { slugifyFindingTitle } from "./finding.js";

export function createWayfinderCore({ workContext, finding, architectureContext, agentExecution, verification, evidence }) {
	assertPort(workContext, ["establish"], PORT_NAMES.WORK_CONTEXT);
	assertPort(architectureContext, ["orient", "assemble"], PORT_NAMES.ARCHITECTURE_CONTEXT);
	assertPort(agentExecution, ["capabilities", "start"], PORT_NAMES.AGENT_EXECUTION);
	assertPort(verification, ["run"], PORT_NAMES.VERIFICATION);
	assertPort(evidence, ["record"], PORT_NAMES.EVIDENCE);
	const findingWorkflow = finding ?? (typeof workContext.recordFinding === "function" ? { execute: (workItem, input) => workContext.recordFinding(workItem, input) } : undefined);

	return {
		async prepareGovernedTask(input) {
			const work = await workContext.establish(input);
			const orientation = await architectureContext.orient({ ...input, work });
			const assembled = await architectureContext.assemble({ ...input, work, orientation });
			const task = createGovernedTask({
				...input,
				workItem: work,
				canonicalSeed: work?.seedPath ?? input.canonicalSeed,
				governingPrompt: assembled.prompt,
				architecturalOrientation: orientation,
				verificationPolicy: input.verificationPolicy ?? assembled.verificationPolicy,
			});
			evidence.record({ type: "governed-task-prepared", workflowKind: task.workflowKind, workItemId: task.workItem?.workItemId, agentCapabilities: agentExecution.capabilities() });
			return task;
		},
		async execute(task) { return agentExecution.start(task); },
		async verify(task, execution) { return verification.run({ task, execution }); },
		async completeExecution(task, execution, context = {}) {
			const state = context.state ?? {};
			const executionState = {
				...(state.execution ?? {}),
				status: execution?.execution_status ?? execution?.status ?? "completed",
				adapter: execution?.adapter ?? task.agentAdapter,
				completed_at: execution?.completed_at ?? new Date().toISOString(),
				...(task.workflowKind !== "audit" && execution?.assistant_text !== undefined ? { assistant_text: execution.assistant_text } : {}),
				...(task.workflowKind !== "audit" && execution?.structured_result !== undefined ? { structured_result: execution.structured_result } : {}),
				...(execution?.parse_status !== undefined ? { parse_status: execution.parse_status } : {}),
			};
			if (executionState.status !== "completed") {
				const incomplete = {
					...state,
					execution: executionState,
					verification: { status: "not_run", overall_result: "NOT_RUN", phases: [], reason: "agent execution did not complete" },
					verificationState: "not_run",
					workflowState: "failed",
				};
				context.onState?.(incomplete);
				context.onEvidence?.({ type: "verification-skipped", workflowKind: task.workflowKind, workItemId: task.workItem?.workItemId, reason: "agent execution did not complete" });
				return { state: incomplete, verification: incomplete.verification, execution: executionState, workflowState: "failed" };
			}
			const auditCompletion = task.workflowKind === "audit"
				? (execution?.structured_result ? parseAuditResult(execution.structured_result) : parseAuditResult(execution?.assistant_text ?? execution?.auditResult ?? execution?.output ?? ""))
				: undefined;
			if (auditCompletion) context.onEvidence?.({ type: "audit-completion-result", workItemId: task.workItem?.workItemId, parseStatus: auditCompletion.status, reason: auditCompletion.reason, verdict: auditCompletion.verdict, rawFindingCount: auditCompletion.rawCandidateCount });
			let result;
			if (task.workflowKind === "audit" && auditCompletion?.status !== "parsed") {
				result = {
					...state,
					execution: executionState,
					verification: { status: "not_run", overall_result: "NOT_RUN", phases: [], reason: "structured audit completion was missing or invalid" },
					verificationState: "not_run",
				};
				context.onState?.(result);
				context.onEvidence?.({ type: "verification-skipped", workflowKind: task.workflowKind, workItemId: task.workItem?.workItemId, reason: result.verification.reason });
			} else {
				result = await verification.run({ task, execution: { ...execution, ...executionState }, state: { ...state, workflowKind: state.workflowKind ?? task.workflowKind }, onState: context.onState, onEvidence: context.onEvidence });
			}
			const next = result?.verification
				? { ...result, execution: executionState }
				: { ...state, execution: executionState, verification: result };
			const verificationResult = next.verification ?? {};
			let auditPersistence = next.auditPersistence;
			if (task.workflowKind === "audit" && executionState.status === "completed") {
				const parsed = auditCompletion ?? { status: "missing", reason: "audit completion result was not provided", candidates: [], rawCandidateCount: 0 };
				const eligible = eligibleAuditFindings(parsed, verificationResult);
				const persisted = [];
				const rejected = [...(parsed.rejected ?? [])];
				const already = new Set(state.auditPersistence?.persistedKeys ?? []);
				for (const candidate of eligible.eligible) {
					const key = findingPersistenceKey(candidate);
					if (already.has(key)) { rejected.push({ candidate, accepted: false, reason: "already persisted" }); continue; }
					try {
						if (!findingWorkflow?.execute) throw new Error("FindingWorkflow is unavailable");
						const result = await findingWorkflow.execute(task.workItem, { ...candidate, slug: candidate.slug ?? slugifyFindingTitle(candidate.title), markdown: findingMarkdown(candidate), ...(state.auditRunId ? { runId: state.auditRunId } : {}) });
						already.add(key);
						persisted.push({ finding: candidate, key, result });
						context.onEvidence?.({ type: "audit-finding-recorded", workItemId: task.workItem?.workItemId, finding: candidate, result, verificationState: verificationResult.status });
					} catch (error) {
						rejected.push({ candidate, accepted: false, reason: `BRFX finding persistence failed: ${error.message}` });
						context.onEvidence?.({ type: "audit-finding-persistence-failed", workItemId: task.workItem?.workItemId, finding: candidate, error: error.message, verificationState: verificationResult.status });
					}
				}
				if (persisted.length > 0 && typeof workContext.validate === "function") {
					try {
						const validation = await workContext.validate(task.workItem);
						context.onEvidence?.({ type: "audit-brfx-validation", workItemId: task.workItem?.workItemId, result: validation });
					} catch (error) {
						rejected.push({ accepted: false, reason: `BRFX control-plane validation failed: ${error.message}` });
					}
				}
				auditPersistence = { ...eligible, parseStatus: parsed.status, persisted, persistedKeys: [...already], rejected, finalFindingCount: persisted.length, persistenceFailed: rejected.some((entry) => /persistence failed|validation failed/.test(String(entry.reason))), verificationState: verificationResult.status };
				context.onEvidence?.({ type: "audit-finding-persistence", workItemId: task.workItem?.workItemId, parseStatus: parsed.status, rawCandidateCount: parsed.rawCandidateCount, acceptedCount: eligible.eligible.length, rejected, finalFindingCount: persisted.length, verificationState: verificationResult.status });
			}
			const auditResultIncomplete = task.workflowKind === "audit" && auditPersistence?.parseStatus !== "parsed";
			const auditPersistenceFailed = task.workflowKind === "audit" && auditPersistence?.persistenceFailed;
			const workflowState = verificationResult.status === "failed" ? "verification_failed" : auditPersistenceFailed ? "finding_persistence_failed" : auditResultIncomplete ? "unverified" : verificationWorkflowState(verificationResult);
			const completed = { ...next, ...(auditPersistence ? { auditPersistence } : {}), ...(auditCompletion ? { auditCompletion } : {}), workflowState, verificationState: verificationResult.status ?? "not_configured" };
			context.onState?.(completed);
			context.onEvidence?.({
				commandKind: task.workflowKind,
				workItemId: task.workItem?.workItemId,
				verificationTransition: { status: workflowState, executionStatus: executionState.status },
			});
			return { state: completed, verification: verificationResult, execution: executionState, workflowState };
	},
	};
}
