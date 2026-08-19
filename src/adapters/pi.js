import { createAgentCapabilities } from "../core/ports.js";
import { parseAuditResult } from "../core/audit-findings.js";

export function extractFinalAssistantText(messages = []) {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		if (typeof message.content === "string") return message.content;
		if (Array.isArray(message.content)) return message.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
	}
	return "";
}

export function extractAuditExecutionResult(messages = []) {
	const assistantText = extractFinalAssistantText(messages);
	const parsed = parseAuditResult(assistantText);
	return {
		execution_status: "completed",
		assistant_text: assistantText,
		structured_result: parsed.status === "parsed" ? { durableFindingCandidates: parsed.candidates } : undefined,
		parse_status: parsed.status,
		parse_reason: parsed.reason,
	};
}

export function createPiAgentExecutionPort(pi) {
	const capabilities = createAgentCapabilities({ resume: true, streaming: true, structuredToolEvents: true, approvals: true, sandboxMutationEnforcement: true, cancellation: true });
	return {
		name: "pi",
		capabilities: () => ({ ...capabilities }),
		async start(task) {
			return pi.sendUserMessage(task.governingMessage ?? task.governingPrompt, { deliverAs: "followUp", expandPromptTemplates: false });
		},
		async continue(task) { return this.start(task); },
		async cancel() { return { status: "cancelled", adapter: "pi" }; },
	};
}
