import { createAgentCapabilities } from "../core/ports.js";
import { parseAuditResult } from "../core/audit-findings.js";

export class AgentExecutionError extends Error {
	constructor(message, options = {}) {
		super(message, options.cause ? { cause: options.cause } : undefined);
		this.name = "AgentExecutionError";
		this.code = options.code ?? "AGENT_EXECUTION_FAILED";
		this.details = options.details;
	}
}

const CODEX_CAPABILITIES = createAgentCapabilities({ resume: true, streaming: true, structuredOutput: true, cancellation: true, sandboxMutationEnforcement: true });

export function codexThreadOptions(task, options = {}) {
	const authoring = task.mutationPolicy === "adr-authoring";
	const investigation = task.mutationPolicy === "audit-read-only" || (task.workflowKind === "adr" && !authoring);
	const writable = task.mutationPolicy === "implement-open-after-transition" || authoring;
	if (!investigation && !writable) throw new AgentExecutionError(`Unsupported mutation policy for Codex: ${task.mutationPolicy}`, { code: "UNSUPPORTED_CAPABILITY_POLICY" });
	return {
		workingDirectory: task.repositoryRoot,
		sandboxMode: investigation ? "read-only" : "workspace-write",
		approvalPolicy: investigation || authoring ? "never" : "on-request",
		networkAccessEnabled: false,
		webSearchMode: "disabled",
		...(options.model ? { model: options.model } : {}),
		...(Array.isArray(options.additionalDirectories) ? { additionalDirectories: options.additionalDirectories } : {}),
	};
}

function itemText(item) { return item?.type === "agent_message" && typeof item.text === "string" ? item.text : ""; }

function parseStructuredResult(finalResponse, outputSchema) {
	if (!outputSchema || typeof finalResponse !== "string") return undefined;
	try { return JSON.parse(finalResponse); } catch (cause) { throw new AgentExecutionError("Codex returned malformed structured output", { code: "MALFORMED_STRUCTURED_RESULT", cause }); }
}

async function defaultCodexFactory(options) {
	try {
		const { Codex } = await import("@openai/codex-sdk");
		return new Codex(options);
	} catch (cause) { throw new AgentExecutionError("Codex SDK/CLI is unavailable", { code: "CODEX_UNAVAILABLE", cause }); }
}

async function changedPaths(repositoryRoot, runner) {
	if (!runner) return [];
	const result = await runner("git", ["status", "--short", "--untracked-files=all"], repositoryRoot);
	if (result?.code !== 0) throw new AgentExecutionError("Unable to verify Codex repository changes", { code: "MUTATION_SCOPE_UNVERIFIABLE", details: result });
	return String(result.stdout ?? "").split(/\r?\n/).map((line) => line.trim().replace(/^[ MADRCU?!]{1,2}\s+/, "")).map((path) => path.split(" -> ").at(-1)).filter(Boolean).sort();
}

async function enforceMutationScope(task, before, runner) {
	if (task.mutationPolicy !== "adr-authoring" || !task.authorizedMutationPath || !runner) return;
	const after = await changedPaths(task.repositoryRoot, runner);
	const allowed = task.authorizedMutationPath.replaceAll("\\", "/");
	const unauthorized = after.filter((path) => path !== allowed && !before.includes(path));
	if (unauthorized.length) throw new AgentExecutionError("Codex changed paths outside the authorized ADR file", { code: "MUTATION_SCOPE_VIOLATION", details: { allowed, unauthorized } });
}

export function createCodexAgentExecutionPort({ client, clientFactory = defaultCodexFactory, codexOptions = {}, repositoryRunner } = {}) {
	let codex = client;
	return {
		name: "codex",
		capabilities: () => ({ ...CODEX_CAPABILITIES }),
		async preflight() { return { ready: true, harness: "codex" }; },
		async start(task) {
			const before = await changedPaths(task.repositoryRoot, repositoryRunner);
			try {
				codex ??= await clientFactory(codexOptions);
				const threadOptions = codexThreadOptions(task, codexOptions);
				const thread = task.threadId && typeof codex.resumeThread === "function" ? codex.resumeThread(task.threadId, threadOptions) : codex.startThread(threadOptions);
				const streamed = await thread.runStreamed(task.governingMessage ?? task.governingPrompt, { ...(task.outputSchema ? { outputSchema: task.outputSchema } : {}), ...(task.signal ? { signal: task.signal } : {}) });
				let finalResponse = "";
				let turnCompleted = false;
				let usage;
				for await (const event of streamed.events) {
					if (event?.type === "item.completed") finalResponse = itemText(event.item) || finalResponse;
					if (event?.type === "turn.completed") { turnCompleted = true; usage = event.usage; }
					if (event?.type === "turn.failed") throw new AgentExecutionError(event.error?.message ?? "Codex turn failed", { code: "CODEX_TURN_FAILED", details: event.error });
				}
				if (!turnCompleted) throw new AgentExecutionError("Codex stream ended without a completed turn", { code: "CODEX_TURN_INCOMPLETE" });
				await enforceMutationScope(task, before, repositoryRunner);
				const structured = parseStructuredResult(finalResponse, task.outputSchema);
				const audit = task.workflowKind === "audit" ? (structured ? parseAuditResult(structured) : parseAuditResult(finalResponse)) : undefined;
				return { execution_status: "completed", adapter: "codex", thread_id: thread.id ?? undefined, model: codexOptions.model, assistant_text: finalResponse, ...(structured !== undefined ? { structured_result: task.workflowKind === "audit" ? { durableFindingCandidates: audit.candidates } : structured } : {}), ...(audit ? { parse_status: audit.status, parse_reason: audit.reason } : {}), usage };
			} catch (error) {
				if (error instanceof AgentExecutionError) throw error;
				throw new AgentExecutionError(error?.message ?? "Codex execution failed", { code: "CODEX_EXECUTION_FAILED", cause: error });
			}
		},
		async continue(task) { return this.start(task); },
		async cancel() { return { status: "cancelled", adapter: "codex" }; },
	};
}
